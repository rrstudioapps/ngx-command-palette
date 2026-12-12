// SPDX-License-Identifier: MIT
// © 2026 rrstudio — ngx-command-palette

import {
  DestroyRef,
  DOCUMENT,
  Injectable,
  Injector,
  Signal,
  assertInInjectionContext,
  computed,
  inject,
  isSignal,
  linkedSignal,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { NavigationExtras, Params, Router, UrlTree } from '@angular/router';

import type {
  Command,
  CommandProvider,
  CommandResult,
  CommandSection,
  CommandSubscribable,
  ActionCommand,
  ParentCommand,
} from './command.model';
import {
  COMMAND_PALETTE_CONFIG,
  currentLabels,
  reportRunError,
  safeCall,
  type CommandPaletteCloseReason,
  type CommandPaletteRecentOptions,
  type CommandPrefix,
} from './config';
import { highlightSegments, matchLabel } from './fuzzy';
import { matchesShortcut, tryParseShortcut, type ParsedShortcut } from './shortcut';
import { routeCommands } from './route-commands';
import { RecentStore, type RecentEntry } from './recent-store';

interface Registration {
  readonly source: () => readonly Command[];
}

interface ProviderState {
  readonly items: readonly Command[];
  readonly loading: boolean;
  readonly error?: unknown;
}

/** In-flight provider request: debounce timer, abort controller and subscription. */
interface PendingRequest {
  timer?: ReturnType<typeof setTimeout>;
  controller?: AbortController;
  subscription?: { unsubscribe(): void };
}

/** Key of the history state entry added by `closeOnBack`. */
const HISTORY_KEY = 'rrCommandPalette';
/** How long a command has to navigate before the entry left by `closeOnBack` is removed. */
const SKIP_DELAY_MS = 400;

function historyMark(document: Document): string | undefined {
  const state = document.defaultView?.history?.state as Record<string, unknown> | null | undefined;
  const mark = state?.[HISTORY_KEY];
  return typeof mark === 'string' ? mark : undefined;
}

export const RECENT_SECTION_ID = 'recent';
export const PINNED_SECTION_ID = 'pinned';

/**
 * State of the command palette. Register commands from any component: they are removed
 * automatically when that component is destroyed.
 */
@Injectable({ providedIn: 'root' })
export class CommandPaletteService {
  private readonly config = inject(COMMAND_PALETTE_CONFIG);
  private readonly router = inject(Router, { optional: true });
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);

  /** The texts in use (see the `labels` option); follows a function or signal given there. */
  readonly labels = computed(() => currentLabels(this.config));

  private readonly recentStore = this.config.recent
    ? new RecentStore(
        (this.config.recent as CommandPaletteRecentOptions).storageKey ?? 'rr-cp:recent',
        (this.config.recent as CommandPaletteRecentOptions).max ?? 5,
        (this.config.recent as CommandPaletteRecentOptions).storage,
        (this.config.recent as CommandPaletteRecentOptions).rank,
      )
    : null;

  private readonly _isOpen = signal(false);
  private readonly _query = signal('');
  private readonly registrations = signal<readonly Registration[]>([]);
  /** Commands built from the router configuration (`routes` option), refreshed on every open. */
  private readonly routeSource = signal<readonly Command[]>([]);
  private readonly providers = signal<readonly CommandProvider[]>([]);
  private readonly providerState = signal<ReadonlyMap<string, ProviderState>>(new Map());
  /** Recents on: not `recent: false` and `recent.enabled` (boolean, function or signal) not false. */
  private readonly recentsOn = computed(() => {
    if (!this.recentStore) return false;
    const enabled = (this.config.recent as CommandPaletteRecentOptions).enabled ?? true;
    return typeof enabled === 'function' ? enabled() : enabled;
  });
  // Reloaded from the storage whenever the recents are switched on, emptied when switched off
  private readonly recents = linkedSignal<boolean, readonly RecentEntry[]>({
    source: this.recentsOn,
    computation: (on) => (on ? (this.recentStore?.load() ?? []) : []),
  });
  private readonly pending = new Map<string, PendingRequest>();
  private readonly pathIds = signal<readonly string[]>([]);
  private readonly promptCommand = signal<ActionCommand | null>(null);
  private returnFocus: HTMLElement | null = null;

  /** Whether the palette is open. */
  readonly isOpen = this._isOpen.asReadonly();
  /** The command asking for a value (see `prompt`), while its second step is shown. */
  readonly prompt = this.promptCommand.asReadonly();
  /** Current search text. */
  readonly query = this._query.asReadonly();

  /**
   * Sub-palettes currently open, outermost first (empty at the top level). It follows the registered
   * commands: if a parent is removed or replaced while open, the path shrinks to what still exists.
   */
  readonly path: Signal<readonly ParentCommand[]> = computed(() => {
    const path: ParentCommand[] = [];
    let level: readonly Command[] = this.commands();
    for (const id of this.pathIds()) {
      const parent = level.find((c): c is ParentCommand => c.id === id && isParent(c));
      if (!parent) break;
      path.push(parent);
      level = parent.children;
    }
    return path;
  });

  /** The commands of the level being shown: the top level or the children of the last parent. */
  private readonly levelCommands: Signal<readonly Command[]> = computed(() => {
    const path = this.path();
    // Children are deduplicated like registered commands: the last one with an id wins
    return path.length ? uniqueById(path[path.length - 1].children) : this.commands();
  });

  /** All registered (synchronous) commands. When two share an id, the last registered wins. */
  readonly commands: Signal<readonly Command[]> = computed(() => {
    const byId = new Map<string, Command>();
    for (const registration of this.registrations()) {
      for (const command of registration.source()) {
        byId.delete(command.id);
        byId.set(command.id, command);
      }
    }
    const generated = this.routeSource();
    if (!generated.length) return [...byId.values()];
    // Generated commands are overridden by a registered one with the same id or the same route
    const taken = new Set<unknown>();
    for (const command of byId.values()) {
      if (typeof command.route === 'string') taken.add(command.route);
    }
    return [...generated.filter((c) => !byId.has(c.id) && !taken.has(c.route)), ...byId.values()];
  });

  /** True while at least one async provider is waiting for results. */
  readonly loading = computed(() => [...this.providerState().values()].some((s) => s.loading));

  /** True when an async provider failed for the current search and none is still loading. */
  readonly failed = computed(
    () =>
      !this.loading() &&
      !this.path().length &&
      !this.promptCommand() &&
      [...this.providerState().values()].some((s) => s.error !== undefined),
  );

  /** The search mode (see the `prefixes` option) the current search starts with, if any. */
  readonly activePrefix: Signal<CommandPrefix | null> = computed(
    () => this.parseQuery(this._query()).prefix,
  );

  /** Sections shown in the list, already filtered and sorted. */
  readonly sections: Signal<readonly CommandSection[]> = computed(() =>
    this.buildSections(this._query()),
  );

  /** Hotkeys reported as invalid, so that each one is logged only once. */
  private readonly invalidHotkeys = new Set<string>();

  /** Leaf commands with a `hotkey`, not hidden, with their parsed keys (invalid ones are left out). */
  private readonly hotkeyCommands = computed(() => {
    const bound: { command: Command; keys: ParsedShortcut[] }[] = [];
    for (const command of descendants(this.commands())) {
      if (!command.hotkey || isParent(command)) continue;
      const keys: ParsedShortcut[] = [];
      for (const hotkey of typeof command.hotkey === 'string' ? [command.hotkey] : command.hotkey) {
        const parsed = tryParseShortcut(hotkey);
        if (parsed) keys.push(parsed);
        else if (!this.invalidHotkeys.has(hotkey)) {
          this.invalidHotkeys.add(hotkey);
          console.error(
            `ngx-command-palette: invalid hotkey "${hotkey}" on command "${command.id}", ignored`,
          );
        }
      }
      if (keys.length) bound.push({ command, keys });
    }
    return bound;
  });

  /**
   * Runs the command bound to the key event, if any (called by the component for every keydown).
   * Returns true when a command matched, so the caller can `preventDefault()`.
   */
  runHotkey(event: KeyboardEvent, apple: boolean): boolean {
    if (this._isOpen()) return false;
    for (const { command, keys } of this.hotkeyCommands()) {
      if (!keys.some((k) => matchesShortcut(event, k, apple))) continue;
      if (command.disabled) return false;
      // A command asking for a value opens the palette on its value step
      if (command.prompt !== undefined) this.open();
      this.execute(command).catch(reportRunError);
      return true;
    }
    return false;
  }

  /** Whether the palette added a history entry that is still on top (`closeOnBack`). */
  private historyEntry = false;
  private backListening = false;

  /** `closeOnBack`: back with the palette open closes it; back onto an entry left behind skips it. */
  private readonly onPopState = (): void => {
    if (this._isOpen() && this.historyEntry) {
      this.historyEntry = false;
      this.closeWith('back');
    } else if (historyMark(this.document) !== undefined) {
      // An entry left by a closed palette has the same URL as the one below: skip it
      this.document.defaultView?.history.back();
    }
  };

  private pushHistoryEntry(): void {
    const win = this.document.defaultView;
    if (!this.config.closeOnBack || !win?.history) return;
    if (!this.backListening) {
      win.addEventListener('popstate', this.onPopState);
      this.backListening = true;
      this.destroyRef.onDestroy(() => win.removeEventListener('popstate', this.onPopState));
    }
    win.history.pushState({ ...(win.history.state as object), [HISTORY_KEY]: 'open' }, '');
    this.historyEntry = true;
  }

  /** Removes the entry added when opening, unless the back button already did. */
  private dropHistoryEntry(reason: CommandPaletteCloseReason): void {
    if (!this.historyEntry) return;
    this.historyEntry = false;
    const history = this.document.defaultView?.history;
    if (!history || historyMark(this.document) !== 'open') return;
    if (reason !== 'run') {
      history.back();
      return;
    }
    // A command may navigate right after closing and push its own entry on top of ours: mark ours to
    // be skipped, and remove it if nothing navigated
    history.replaceState({ ...(history.state as object), [HISTORY_KEY]: 'skip' }, '');
    setTimeout(() => {
      if (historyMark(this.document) === 'skip') history.back();
    }, SKIP_DELAY_MS);
  }

  /** Opens the palette, optionally with an initial query. */
  open(query = ''): void {
    const wasOpen = this._isOpen();
    if (!wasOpen) {
      const active = this.document.activeElement;
      // No instanceof HTMLElement: the class does not exist during SSR
      this.returnFocus =
        active &&
        active !== this.document.body &&
        typeof (active as HTMLElement).focus === 'function'
          ? (active as HTMLElement)
          : null;
    }
    this.refreshRoutes();
    if (!wasOpen) this.pushHistoryEntry();
    this._isOpen.set(true);
    this.pathIds.set([]);
    this.promptCommand.set(null);
    this.setQuery(query);
    if (!wasOpen) safeCall('onOpen', this.config.onOpen);
  }

  /** Rebuilds the commands of the `routes` option from the current router configuration. */
  private refreshRoutes(): void {
    const option = this.config.routes;
    if (!option || !this.router) return;
    const router = this.router;
    const options = option === true ? {} : option;
    const group = this.labels().routesGroup;
    try {
      this.routeSource.set(
        runInInjectionContext(this.injector, () => routeCommands(router.config, options, group)),
      );
    } catch (error) {
      // A throwing filter/describe must not stop the palette from opening: keep the previous commands
      console.error(
        'ngx-command-palette: building the commands of the routes option failed',
        error,
      );
    }
  }

  /** Closes the palette, cancels pending searches and restores the focus. */
  close(): void {
    this.closeWith('api');
  }

  /** Gives the focus back as the `restoreFocus` option says. */
  private restoreFocus(previous: HTMLElement | null): void {
    const option = this.config.restoreFocus;
    if (option === false) return;
    let target: HTMLElement | null = previous;
    if (typeof option === 'function') {
      try {
        const custom = option();
        if (custom?.isConnected && typeof custom.focus === 'function') target = custom;
      } catch (error) {
        console.error('ngx-command-palette: the restoreFocus function threw', error);
      }
    }
    if (target?.isConnected) target.focus({ preventScroll: true });
  }

  /** Closes the palette telling `onClose` why. */
  closeWith(reason: CommandPaletteCloseReason): void {
    if (!this._isOpen()) return;
    this._isOpen.set(false);
    this.cancelAll();
    this._query.set('');
    this.pathIds.set([]);
    this.promptCommand.set(null);
    this.providerState.set(new Map());
    const previous = this.returnFocus;
    this.returnFocus = null;
    this.restoreFocus(previous);
    this.dropHistoryEntry(reason);
    safeCall('onClose', this.config.onClose, reason);
  }

  toggle(): void {
    if (this._isOpen()) this.closeWith('toggle');
    else this.open();
  }

  /** Updates the search text and schedules the async providers. */
  setQuery(query: string): void {
    this._query.set(query);
    if (this._isOpen()) this.scheduleProviders();
  }

  /**
   * Goes back `levels` levels of a sub-palette or value step (one by default) and clears the search.
   * Returns `false`, doing nothing, when the top level is already shown.
   */
  back(levels = 1): boolean {
    const path = this.path();
    let remaining = levels;
    if (levels < 1 || !(path.length || this.promptCommand())) return false;
    if (this.promptCommand()) {
      this.promptCommand.set(null);
      remaining--;
    }
    if (remaining > 0) {
      this.pathIds.set(path.slice(0, Math.max(0, path.length - remaining)).map((c) => c.id));
    }
    this.setQuery('');
    return true;
  }

  /**
   * Registers commands (an array or a signal of arrays). Called in an injection context
   * (constructor, field initializer) they are removed when that context is destroyed.
   * Returns a function that removes them earlier.
   */
  register(
    commands: readonly Command[] | Signal<readonly Command[]>,
    destroyRef?: DestroyRef,
  ): () => void {
    const registration: Registration = { source: isSignal(commands) ? commands : () => commands };
    this.registrations.update((list) => [...list, registration]);
    const remove = () =>
      this.registrations.update((list) => list.filter((r) => r !== registration));
    return this.bindToDestroy(remove, destroyRef);
  }

  /** Registers an async provider. Same lifetime rules as {@link register}. */
  registerProvider(provider: CommandProvider, destroyRef?: DestroyRef): () => void {
    this.providers.update((list) => [...list.filter((p) => p.id !== provider.id), provider]);
    if (this._isOpen() && !this.path().length && !this.promptCommand())
      this.scheduleProvider(provider, this._query());
    const remove = () => {
      if (!this.providers().includes(provider)) return;
      this.cancel(provider.id);
      this.providers.update((list) => list.filter((p) => p !== provider));
      this.providerState.update((map) => {
        const next = new Map(map);
        next.delete(provider.id);
        return next;
      });
    };
    return this.bindToDestroy(remove, destroyRef);
  }

  /** Executes a command: saves it in the recents, closes the palette, then navigates or runs it. */
  async execute(command: Command): Promise<void> {
    if (command.disabled) return;
    if (isParent(command)) {
      if (!this.levelCommands().some((c) => c.id === command.id)) {
        throw new Error('ngx-command-palette: only registered commands can have children');
      }
      // Providers search the top level only: drop their requests and results while inside a sub-palette
      this.cancelAll();
      this.providerState.set(new Map());
      // From the live path: ids of parents removed meanwhile must not stay in front of the new one
      this.pathIds.set([...this.path().map((c) => c.id), command.id]);
      this.setQuery('');
      return;
    }
    let query = this.parseQuery(this._query()).text;
    let value: string | undefined;
    if (!isParent(command) && command.prompt !== undefined) {
      if (this.promptCommand()?.id !== command.id) {
        // First step: ask for the value
        this.cancelAll();
        this.providerState.set(new Map());
        this.promptCommand.set(command as ActionCommand);
        this.setQuery('');
        return;
      }
      query = value = this._query().trim();
      if (!value) return;
    }
    if (this.recentStore && this.recentsOn())
      this.recents.set(this.recentStore.add(command, this.recents()));
    const closes = command.closeOnRun ?? this.config.closeOnSelect;
    if (closes) this.closeWith('run');
    else if (value !== undefined) {
      // Stays open: leave the value step and show the list again
      this.promptCommand.set(null);
      this.setQuery('');
    }
    if (command.route !== undefined) {
      if (!this.router) throw new Error('ngx-command-palette: route commands need provideRouter()');
      const { route, navigationExtras } = command;
      await (typeof route === 'string'
        ? this.router.navigateByUrl(this.urlWithExtras(route, navigationExtras), navigationExtras)
        : this.router.navigate(route as unknown[], navigationExtras));
    } else {
      await command.run(value === undefined ? { query } : { query, value });
    }
    safeCall('onRun', this.config.onRun, command);
  }

  /**
   * `navigateByUrl` ignores `queryParams` and `fragment` in the extras: merge them into the string route, so
   * `route: '/users'` with `navigationExtras: { queryParams: { q } }` works like the array form. A `null` or
   * `undefined` query param removes it, as with `router.navigate`.
   */
  private urlWithExtras(route: string, extras: NavigationExtras | undefined): string | UrlTree {
    if (!extras || (extras.queryParams == null && extras.fragment === undefined)) return route;
    const tree = this.router!.parseUrl(route);
    if (extras.queryParams) {
      const params: Params = { ...tree.queryParams };
      for (const [key, value] of Object.entries(extras.queryParams)) {
        if (value == null) delete params[key];
        else params[key] = value;
      }
      tree.queryParams = params;
    }
    if (extras.fragment !== undefined) tree.fragment = extras.fragment;
    return tree;
  }

  /** Removes all recents. */
  clearRecent(): void {
    this.recentStore?.clear();
    this.recents.set([]);
  }

  // ---- internals ----

  private bindToDestroy(remove: () => void, destroyRef?: DestroyRef): () => void {
    const ref = destroyRef ?? currentDestroyRef();
    const unsubscribe = ref?.onDestroy(remove);
    return () => {
      unsubscribe?.();
      remove();
    };
  }

  /** Splits the raw search into the mode it starts with (if any) and the text to search. */
  private parseQuery(raw: string): { prefix: CommandPrefix | null; text: string } {
    const trimmed = raw.trim();
    const prefix =
      this.config.prefixes.find((p) => p.prefix && trimmed.startsWith(p.prefix)) ?? null;
    return { prefix, text: prefix ? trimmed.slice(prefix.prefix.length).trim() : trimmed };
  }

  private buildSections(rawQuery: string): CommandSection[] {
    const defaultGroup = this.labels().defaultGroup;
    const prompt = this.promptCommand();
    if (prompt) {
      const items = [toResult(prompt, `x:${prompt.id}`, 0, [])];
      return [{ id: 'prompt', label: prompt.group ?? defaultGroup, items }];
    }
    const { prefix, text: query } = this.parseQuery(rawQuery);
    const levelCommands = this.levelCommands();
    const commands = prefix
      ? levelCommands.filter((c) => inPrefix(c, prefix, defaultGroup))
      : levelCommands;
    const groups = new Map<string, CommandResult[]>();
    const push = (group: string, result: CommandResult) => {
      const list = groups.get(group);
      if (list) list.push(result);
      else groups.set(group, [result]);
    };
    const sections: CommandSection[] = [];

    const topLevel = !this.path().length;
    if (!query) {
      const pinned = prefix
        ? []
        : commands
            .filter((c) => !isHidden(c) && isPinned(c))
            .map((c) => toResult(c, `pin:${c.id}`, 0, []));
      if (pinned.length)
        sections.push({ id: PINNED_SECTION_ID, label: this.labels().pinned, items: pinned });
      const pinnedIds = new Set(pinned.map((r) => r.command.id));
      const recent =
        topLevel && !prefix
          ? this.recentResults(commands).filter((r) => !pinnedIds.has(r.command.id))
          : [];
      if (recent.length)
        sections.push({ id: RECENT_SECTION_ID, label: this.labels().recent, items: recent });
      let listed = 0;
      for (const command of commands) {
        if (isHidden(command)) continue;
        if (listed++ >= this.config.maxEmptyResults) break;
        const group = command.group ?? defaultGroup;
        push(group, toResult(command, `g:${group}:${command.id}`, 0, []));
      }
    } else {
      const scored: CommandResult[] = [];
      for (const command of commands) {
        if (isHidden(command)) continue;
        const match = this.config.filter(query, command);
        if (!match) continue;
        const group = command.group ?? defaultGroup;
        scored.push(toResult(command, `g:${group}:${command.id}`, match.score, match.indices));
      }
      // Stable sort: equal scores keep the registration order
      scored.sort((a, b) => b.score - a.score);
      for (const result of scored.slice(0, this.config.maxResults)) {
        push(result.command.group ?? defaultGroup, result);
      }
    }
    for (const [label, items] of groups) sections.push({ id: `g:${label}`, label, items });

    // Async results: server order, highlighted when the label matches
    const states = this.providerState();
    for (const provider of topLevel ? this.providers() : []) {
      if (prefix && (prefix.kind || (prefix.groups && !prefix.groups.includes(provider.group))))
        continue;
      const state = states.get(provider.id);
      if (!state?.items.length) continue;
      const items = uniqueById(state.items)
        .filter((command) => !isHidden(command))
        .map((command) => {
          const match = query ? matchLabel(query, command.label) : null;
          return toResult(
            command,
            `p:${provider.id}:${command.id}`,
            match?.score ?? 0,
            match?.indices ?? [],
          );
        });
      if (items.length) sections.push({ id: `p:${provider.id}`, label: provider.group, items });
    }
    return query || prompt ? sections : this.orderSections(sections);
  }

  /** Applies `sectionOrder` (empty search only): listed sections first, then Pinned/Recent, then the rest. */
  private orderSections(sections: CommandSection[]): CommandSection[] {
    const order = this.config.sectionOrder;
    if (!order.length) return sections;
    const rank = (s: CommandSection): number => {
      let i = order.indexOf(s.id);
      if (i < 0) i = order.indexOf(s.label);
      return i;
    };
    const listed = sections.filter((s) => rank(s) >= 0).sort((a, b) => rank(a) - rank(b));
    const rest = sections.filter((s) => rank(s) < 0);
    // Not listed: Pinned and Recent keep their place on top, the others follow in registration order
    const top = rest.filter((s) => s.id === PINNED_SECTION_ID || s.id === RECENT_SECTION_ID);
    return [...top, ...listed, ...rest.filter((s) => !top.includes(s))];
  }

  private recentResults(commands: readonly Command[]): CommandResult[] {
    if (!this.recentStore || !this.recentsOn()) return [];
    const byId = new Map(descendants(commands).map((c) => [c.id, c]));
    const results: CommandResult[] = [];
    for (const entry of this.recents()) {
      // Still registered, or rebuilt from the saved route (e.g. a customer from an API)
      const command: Command | undefined =
        byId.get(entry.id) ??
        (entry.route !== undefined
          ? {
              id: entry.id,
              label: entry.label,
              route: entry.route,
              ...(entry.group ? { group: entry.group } : {}),
              ...(entry.description ? { description: entry.description } : {}),
            }
          : undefined);
      if (command && !command.disabled && !isHidden(command)) {
        results.push(toResult(command, `r:${entry.id}`, 0, []));
      }
    }
    return results;
  }

  private scheduleProviders(): void {
    if (this.path().length || this.promptCommand()) return;
    const query = this._query();
    for (const provider of this.providers()) this.scheduleProvider(provider, query);
  }

  private scheduleProvider(provider: CommandProvider, rawQuery: string): void {
    this.cancel(provider.id);
    const { prefix, text: query } = this.parseQuery(rawQuery);
    if (prefix && (prefix.kind || (prefix.groups && !prefix.groups.includes(provider.group)))) {
      this.setProviderState(provider.id, null);
      return;
    }
    if (query.length < (provider.minQueryLength ?? 1)) {
      this.setProviderState(provider.id, null);
      return;
    }
    const previous = this.providerState().get(provider.id);
    this.setProviderState(provider.id, { items: previous?.items ?? [], loading: true });
    const request: PendingRequest = {};
    this.pending.set(provider.id, request);
    request.timer = setTimeout(() => {
      request.timer = undefined;
      const controller = new AbortController();
      request.controller = controller;
      const done = (state: ProviderState) => {
        if (!controller.signal.aborted && this.pending.get(provider.id) === request) {
          this.setProviderState(provider.id, state);
          if (state.error !== undefined) {
            console.error(
              `ngx-command-palette: the search of provider "${provider.id}" failed`,
              state.error,
            );
          }
        }
      };
      let result: ReturnType<CommandProvider['search']>;
      try {
        result = provider.search(query, controller.signal);
      } catch (error) {
        done({ items: [], loading: false, error: error ?? true });
        return;
      }
      if (isSubscribable(result)) {
        request.subscription = result.subscribe({
          next: (items) => done({ items, loading: false }),
          error: (error) => done({ items: [], loading: false, error: error ?? true }),
          complete: () => {
            const state = this.providerState().get(provider.id);
            if (state?.loading) done({ items: state.items, loading: false });
          },
        });
      } else {
        Promise.resolve(result).then(
          (items) => done({ items, loading: false }),
          (error: unknown) => done({ items: [], loading: false, error: error ?? true }),
        );
      }
    }, provider.debounceMs ?? this.config.debounceMs);
  }

  private setProviderState(id: string, state: ProviderState | null): void {
    this.providerState.update((map) => {
      const next = new Map(map);
      if (state) next.set(id, state);
      else next.delete(id);
      return next;
    });
  }

  private cancel(id: string): void {
    const request = this.pending.get(id);
    if (!request) return;
    this.pending.delete(id);
    if (request.timer) clearTimeout(request.timer);
    request.controller?.abort();
    request.subscription?.unsubscribe();
  }

  private cancelAll(): void {
    for (const id of [...this.pending.keys()]) this.cancel(id);
  }
}

function toResult(
  command: Command,
  key: string,
  score: number,
  indices: readonly number[],
): CommandResult {
  return { command, key, score, indices, segments: highlightSegments(command.label, indices) };
}

function inPrefix(command: Command, prefix: CommandPrefix, defaultGroup: string): boolean {
  if (prefix.groups && !prefix.groups.includes(command.group ?? defaultGroup)) return false;
  if (prefix.kind === 'route') return command.route !== undefined;
  if (prefix.kind === 'action') return typeof command.run === 'function';
  return true;
}

/** The commands with duplicate ids removed: the last one with an id wins, in its own position. */
function uniqueById(commands: readonly Command[]): readonly Command[] {
  const byId = new Map<string, Command>();
  for (const command of commands) {
    byId.delete(command.id);
    byId.set(command.id, command);
  }
  return byId.size === commands.length ? commands : [...byId.values()];
}

function isPinned(command: Command): boolean {
  const { pinned } = command;
  return typeof pinned === 'function' ? pinned() : !!pinned;
}

function isParent(command: Command): command is ParentCommand {
  return Array.isArray(command.children);
}

/** The commands and, recursively, the children of those that are not hidden (for the recents). */
function descendants(commands: readonly Command[]): Command[] {
  const all: Command[] = [];
  for (const command of commands) {
    if (isHidden(command)) continue;
    all.push(command);
    if (isParent(command)) all.push(...descendants(command.children));
  }
  return all;
}

/** Reads `hidden` (a boolean, a function or a signal) so that signals are tracked by the caller. */
function isHidden(command: Command): boolean {
  const { hidden } = command;
  return typeof hidden === 'function' ? hidden() : !!hidden;
}

function isSubscribable<T>(value: unknown): value is CommandSubscribable<T> {
  return !!value && typeof (value as { subscribe?: unknown }).subscribe === 'function';
}

function currentDestroyRef(): DestroyRef | null {
  try {
    return inject(DestroyRef, { optional: true });
  } catch {
    // Outside an injection context: removal stays manual
    return null;
  }
}

/**
 * Registers commands for the lifetime of the current component/service.
 * Must be called in an injection context.
 */
export function injectCommands(
  commands: readonly Command[] | Signal<readonly Command[]>,
): () => void {
  assertInInjectionContext(injectCommands);
  return inject(CommandPaletteService).register(commands, inject(DestroyRef));
}

/** Registers an async provider for the lifetime of the current component/service. */
export function injectCommandProvider(provider: CommandProvider): () => void {
  assertInInjectionContext(injectCommandProvider);
  return inject(CommandPaletteService).registerProvider(provider, inject(DestroyRef));
}
