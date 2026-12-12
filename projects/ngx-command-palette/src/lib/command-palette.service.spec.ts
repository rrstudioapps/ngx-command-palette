// SPDX-License-Identifier: MIT
// © 2026 rrstudio — ngx-command-palette

import { Component, DOCUMENT, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, UrlTree, provideRouter } from '@angular/router';

import type { Command, CommandProvider } from './command.model';
import {
  CommandPaletteService,
  injectCommandProvider,
  injectCommands,
} from './command-palette.service';
import { DEFAULT_COMMAND_PALETTE_LABELS, provideCommandPalette } from './config';

const noop = () => undefined;

function setup(options: Parameters<typeof provideCommandPalette>[0] = {}) {
  localStorage.clear();
  TestBed.configureTestingModule({
    providers: [provideRouter([]), provideCommandPalette({ debounceMs: 100, ...options })],
  });
  return TestBed.inject(CommandPaletteService);
}

function labels(service: CommandPaletteService) {
  return service.sections().map((s) => [s.label, s.items.map((i) => i.command.label)]);
}

describe('CommandPaletteService', () => {
  afterEach(() => vi.useRealTimers());

  it('opens, closes and toggles; closing resets the query', () => {
    const service = setup();
    service.open('abc');
    expect(service.isOpen()).toBe(true);
    expect(service.query()).toBe('abc');
    service.close();
    expect(service.isOpen()).toBe(false);
    expect(service.query()).toBe('');
    service.toggle();
    expect(service.isOpen()).toBe(true);
  });

  it('groups commands by section in registration order', () => {
    const service = setup();
    service.register([
      { id: 'home', label: 'Home', group: 'Navigation', route: '/' },
      { id: 'theme', label: 'Toggle theme', run: noop },
      { id: 'set', label: 'Settings', group: 'Navigation', route: '/settings' },
    ]);
    expect(labels(service)).toEqual([
      ['Navigation', ['Home', 'Settings']],
      ['Commands', ['Toggle theme']],
    ]);
  });

  it('filters and sorts by score with a query', () => {
    const service = setup();
    service.register([
      { id: 'a', label: 'Reset password', run: noop },
      { id: 'b', label: 'Settings', run: noop },
      { id: 'c', label: 'Open billing', run: noop },
    ]);
    service.open('set');
    expect(labels(service)).toEqual([['Commands', ['Settings', 'Reset password']]]);
    expect(service.sections()[0].items[0].segments[0]).toEqual({ text: 'Set', match: true });
  });

  it('respects maxResults', () => {
    const service = setup({ maxResults: 2 });
    service.register(['aa', 'ab', 'ac'].map((label) => ({ id: label, label, run: noop })));
    service.open('a');
    expect(service.sections()[0].items).toHaveLength(2);
  });

  it('accepts a signal and updates when it changes', () => {
    const service = setup();
    const list = signal<Command[]>([{ id: 'x', label: 'X', run: noop }]);
    service.register(list);
    expect(service.commands().map((c) => c.id)).toEqual(['x']);
    list.set([{ id: 'y', label: 'Y', run: noop }]);
    expect(service.commands().map((c) => c.id)).toEqual(['y']);
  });

  it('lets the last registration win for duplicated ids', () => {
    const service = setup();
    service.register([{ id: 'x', label: 'First', run: noop }]);
    service.register([{ id: 'x', label: 'Second', run: noop }]);
    expect(service.commands().map((c) => c.label)).toEqual(['Second']);
  });

  it('unregisters with the returned function', () => {
    const service = setup();
    const remove = service.register([{ id: 'x', label: 'X', run: noop }]);
    remove();
    expect(service.commands()).toEqual([]);
  });

  it('removes commands and providers when the component is destroyed', () => {
    const service = setup();
    @Component({ template: '' })
    class Page {
      constructor() {
        injectCommands([{ id: 'page', label: 'Page command', run: noop }]);
        injectCommandProvider({ id: 'p', group: 'P', search: async () => [] });
        // register() called in the constructor is bound to destroy as well
        TestBedService.register([{ id: 'ctor', label: 'Ctor', run: noop }]);
      }
    }
    const TestBedService = service;
    const fixture = TestBed.createComponent(Page);
    expect(service.commands().map((c) => c.id)).toEqual(['page', 'ctor']);
    fixture.destroy();
    expect(service.commands()).toEqual([]);
  });

  it('runs action commands with the query and closes', async () => {
    const service = setup();
    const run = vi.fn();
    service.register([{ id: 'x', label: 'X', run }]);
    service.open('x');
    await service.execute(service.commands()[0]);
    expect(run).toHaveBeenCalledWith({ query: 'x' });
    expect(service.isOpen()).toBe(false);
  });

  it('navigates route commands', async () => {
    const service = setup();
    const router = TestBed.inject(Router);
    const byUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    const nav = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    await service.execute({ id: 'a', label: 'A', route: '/a?x=1' });
    await service.execute({
      id: 'b',
      label: 'B',
      route: ['/b', 2],
      navigationExtras: { fragment: 'top' },
    });
    expect(byUrl).toHaveBeenCalledWith('/a?x=1', undefined);
    expect(nav).toHaveBeenCalledWith(['/b', 2], { fragment: 'top' });
  });

  it('merges queryParams and fragment from navigationExtras into a string route', async () => {
    const service = setup();
    const router = TestBed.inject(Router);
    const byUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    const extras = { queryParams: { q: 'a@b.test', x: null }, fragment: 'top', replaceUrl: true };
    await service.execute({
      id: 'a',
      label: 'A',
      route: '/users?x=1&y=2',
      navigationExtras: extras,
    });
    const [url, passed] = byUrl.mock.calls[0];
    expect(router.serializeUrl(url as UrlTree)).toBe('/users?y=2&q=a@b.test#top');
    expect(passed).toBe(extras);
  });

  it('does not execute disabled commands', async () => {
    const service = setup();
    const run = vi.fn();
    service.open();
    await service.execute({ id: 'x', label: 'X', disabled: true, run });
    expect(run).not.toHaveBeenCalled();
    expect(service.isOpen()).toBe(true);
  });

  it('shows recents with an empty query, rebuilding route commands that are gone', async () => {
    const service = setup();
    const remove = service.register([
      { id: 'a', label: 'Alpha', run: noop },
      { id: 'b', label: 'Beta', run: noop },
    ]);
    await service.execute(service.commands()[1]);
    // an async result with a route is not registered but stays in recents
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    await service.execute({
      id: 'customer-1',
      label: 'Ada Lovelace',
      group: 'Customers',
      route: '/c/1',
    });
    expect(labels(service)[0]).toEqual(['Recent', ['Ada Lovelace', 'Beta']]);
    expect(JSON.parse(localStorage.getItem('rr-cp:recent')!)).toHaveLength(2);

    remove();
    // Beta (an action) is no longer registered and cannot be rebuilt: it disappears
    expect(labels(service)[0]).toEqual(['Recent', ['Ada Lovelace']]);
    service.clearRecent();
    expect(service.sections()).toEqual([]);
  });

  describe('recent.storage', () => {
    const memory = () => {
      const data = new Map<string, string>();
      return {
        data,
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => void data.set(k, v),
        removeItem: (k: string) => void data.delete(k),
      };
    };

    it('saves recents in the given storage instead of localStorage', async () => {
      const storage = memory();
      const service = setup({ recent: { storage } });
      service.register([{ id: 'a', label: 'Alpha', run: noop }]);
      await service.execute(service.commands()[0]);
      expect(JSON.parse(storage.data.get('rr-cp:recent')!)).toHaveLength(1);
      expect(localStorage.getItem('rr-cp:recent')).toBeNull();
    });

    it('loads the recents already in the given storage', () => {
      const storage = memory();
      storage.data.set('rr-cp:recent', JSON.stringify([{ id: 'a', label: 'Alpha' }]));
      const service = setup({ recent: { storage } });
      service.register([{ id: 'a', label: 'Alpha', run: noop }]);
      expect(labels(service)[0]).toEqual(['Recent', ['Alpha']]);
    });

    it('works with sessionStorage', async () => {
      sessionStorage.clear();
      const service = setup({ recent: { storage: sessionStorage } });
      service.register([{ id: 'a', label: 'Alpha', run: noop }]);
      await service.execute(service.commands()[0]);
      expect(sessionStorage.getItem('rr-cp:recent')).not.toBeNull();
      expect(localStorage.getItem('rr-cp:recent')).toBeNull();
    });

    it('keeps working when the storage throws', async () => {
      const boom = () => {
        throw new Error('blocked');
      };
      const service = setup({
        recent: { storage: { getItem: boom, setItem: boom, removeItem: boom } },
      });
      service.register([{ id: 'a', label: 'Alpha', run: noop }]);
      await service.execute(service.commands()[0]);
      // recents stay in memory for this session
      expect(labels(service)[0]).toEqual(['Recent', ['Alpha']]);
      expect(() => service.clearRecent()).not.toThrow();
    });

    it('does not save anything with `storage: null`', async () => {
      const service = setup({ recent: { storage: null } });
      service.register([{ id: 'a', label: 'Alpha', run: noop }]);
      await service.execute(service.commands()[0]);
      expect(localStorage.getItem('rr-cp:recent')).toBeNull();
    });
  });

  it('can disable recents', async () => {
    const service = setup({ recent: false });
    service.register([{ id: 'a', label: 'Alpha', run: noop }]);
    await service.execute(service.commands()[0]);
    expect(labels(service)).toEqual([['Commands', ['Alpha']]]);
    expect(localStorage.getItem('rr-cp:recent')).toBeNull();
  });

  it('restores focus on close', () => {
    const service = setup();
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
    service.open();
    (document.activeElement as HTMLElement).blur();
    service.close();
    expect(document.activeElement).toBe(button);
    button.remove();
  });

  describe('hidden commands', () => {
    it('are not listed or searched, unlike disabled ones', () => {
      const service = setup({ recent: false });
      service.register([
        { id: 'a', label: 'Alpha', run: noop },
        { id: 'b', label: 'Alpha secret', hidden: true, run: noop },
        { id: 'c', label: 'Alpha locked', disabled: true, run: noop },
      ]);
      service.open();
      expect(labels(service)).toEqual([['Commands', ['Alpha', 'Alpha locked']]]);
      service.setQuery('alpha');
      expect(labels(service)[0][1]).toEqual(['Alpha', 'Alpha locked']);
      // Still registered: only the list hides it
      expect(service.commands().map((c) => c.id)).toEqual(['a', 'b', 'c']);
    });

    it('follow a signal or a function, updating the list', () => {
      const service = setup({ recent: false });
      const loggedIn = signal(false);
      const flag = signal(false);
      service.register([
        { id: 'a', label: 'Alpha', run: noop },
        { id: 'b', label: 'Account', hidden: () => !loggedIn(), run: noop },
        { id: 'c', label: 'Admin', hidden: flag, run: noop },
      ]);
      service.open();
      const visible = () => labels(service)[0][1];
      expect(visible()).toEqual(['Alpha', 'Admin']);
      loggedIn.set(true);
      expect(visible()).toEqual(['Alpha', 'Account', 'Admin']);
      flag.set(true);
      expect(visible()).toEqual(['Alpha', 'Account']);
      loggedIn.set(false);
      expect(visible()).toEqual(['Alpha']);
      flag.set(false);
      expect(visible()).toEqual(['Alpha', 'Admin']);
    });

    it('are left out of the recents until they are visible again', async () => {
      const service = setup();
      const hidden = signal(false);
      const command: Command = { id: 'a', label: 'Alpha', hidden, run: noop };
      service.register([command]);
      await service.execute(command);
      service.open();
      expect(service.sections()[0].label).toBe('Recent');
      hidden.set(true);
      expect(service.sections()).toEqual([]);
      hidden.set(false);
      expect(service.sections()[0].label).toBe('Recent');
    });

    it('are removed from provider results, and an empty section is not shown', async () => {
      vi.useFakeTimers();
      const service = setup();
      service.registerProvider({
        id: 'p',
        group: 'Remote',
        search: async () =>
          [
            { id: 'r1', label: 'Visible', route: '/1' },
            { id: 'r2', label: 'Hidden', hidden: true, route: '/2' },
          ] as Command[],
      });
      service.registerProvider({
        id: 'q',
        group: 'Only hidden',
        search: async () => [{ id: 'r3', label: 'Nope', hidden: true, route: '/3' }] as Command[],
      });
      service.open('x');
      await vi.advanceTimersByTimeAsync(100);
      expect(labels(service)).toEqual([['Remote', ['Visible']]]);
    });

    it('highlights the words of a provider result found in any order', async () => {
      vi.useFakeTimers();
      const service = setup();
      service.registerProvider({
        id: 'p',
        group: 'Remote',
        search: async () => [{ id: 'r1', label: 'Open settings', route: '/1' }] as Command[],
      });
      service.open('settings open');
      await vi.advanceTimersByTimeAsync(100);
      const [item] = service.sections().flatMap((s) => s.items);
      expect(item.command.label).toBe('Open settings');
      expect(item.indices).toEqual([0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12]);
    });
  });

  describe('sub-palettes', () => {
    const tree = (): Command[] => [
      {
        id: 'theme',
        label: 'Theme',
        children: [
          { id: 'dark', label: 'Dark', run: noop },
          { id: 'light', label: 'Light', run: noop },
          { id: 'colors', label: 'Colors', children: [{ id: 'red', label: 'Red', run: noop }] },
        ],
      },
      { id: 'home', label: 'Home', route: '/' },
    ];
    const ids = (service: CommandPaletteService) => service.path().map((p) => p.id);

    it('opens the children of a parent without closing, and clears the search', async () => {
      const service = setup();
      service.register(tree());
      service.open('the');
      await service.execute(service.commands()[0]);
      expect(service.isOpen()).toBe(true);
      expect(service.query()).toBe('');
      expect(ids(service)).toEqual(['theme']);
      expect(labels(service)).toEqual([['Commands', ['Dark', 'Light', 'Colors']]]);
    });

    it('searches only inside the current level', async () => {
      const service = setup();
      service.register(tree());
      service.open();
      await service.execute(service.commands()[0]);
      service.setQuery('home');
      expect(service.sections()).toEqual([]);
      service.setQuery('da');
      expect(labels(service)).toEqual([['Commands', ['Dark']]]);
    });

    it('opens a parent after an open one was removed, from the live path', async () => {
      const service = setup();
      const commands = signal(tree());
      service.register(commands);
      service.open();
      await service.execute(service.commands()[0]);
      await service.execute(service.commands()[0].children![2]);
      expect(ids(service)).toEqual(['theme', 'colors']);
      // "Colors" disappears while open: the path shrinks to "Theme"
      commands.set([
        {
          id: 'theme',
          label: 'Theme',
          children: [
            { id: 'fonts', label: 'Fonts', children: [{ id: 'mono', label: 'Mono', run: noop }] },
          ],
        },
      ]);
      expect(ids(service)).toEqual(['theme']);
      await service.execute(service.commands()[0].children![0]);
      expect(ids(service)).toEqual(['theme', 'fonts']);
      expect(labels(service)).toEqual([['Commands', ['Mono']]]);
    });

    it('is back at the top level (recents, providers) when every open parent is removed', async () => {
      vi.useFakeTimers();
      const service = setup();
      const commands = signal(tree());
      service.register(commands);
      const search = vi.fn(async () => [{ id: 'c', label: 'Customer', route: '/c' } as Command]);
      service.registerProvider({ id: 'customers', group: 'Customers', search });
      service.open();
      await service.execute(service.commands()[0]);
      commands.set([{ id: 'home', label: 'Home', route: '/' }]);
      expect(ids(service)).toEqual([]);
      service.setQuery('c');
      await vi.advanceTimersByTimeAsync(100);
      expect(search).toHaveBeenCalledTimes(1);
      expect(labels(service)).toEqual([['Customers', ['Customer']]]);
    });

    it('lists children with the same id once (the last wins)', async () => {
      const service = setup();
      service.register([
        {
          id: 'p',
          label: 'P',
          children: [
            { id: 'x', label: 'First', run: noop },
            { id: 'x', label: 'Second', run: noop },
          ],
        },
      ]);
      service.open();
      await service.execute(service.commands()[0]);
      expect(labels(service)).toEqual([['Commands', ['Second']]]);
    });

    it('goes back one or more levels and clears the search', async () => {
      const service = setup();
      service.register(tree());
      service.open();
      const theme = service.commands()[0];
      await service.execute(theme);
      await service.execute(theme.children![2]);
      expect(ids(service)).toEqual(['theme', 'colors']);
      expect(labels(service)).toEqual([['Commands', ['Red']]]);
      service.setQuery('r');
      expect(service.back()).toBe(true);
      expect(ids(service)).toEqual(['theme']);
      expect(service.query()).toBe('');
      await service.execute(theme.children![2]);
      expect(service.back(2)).toBe(true);
      expect(ids(service)).toEqual([]);
      expect(labels(service)[0][1]).toEqual(['Theme', 'Home']);
      expect(service.back()).toBe(false);
      expect(service.back(0)).toBe(false);
    });

    it('starts at the top level every time it opens', async () => {
      const service = setup();
      service.register(tree());
      service.open();
      await service.execute(service.commands()[0]);
      service.close();
      expect(ids(service)).toEqual([]);
      service.open();
      await service.execute(service.commands()[0]);
      service.open('x');
      expect(ids(service)).toEqual([]);
    });

    it('does not enter a disabled parent', async () => {
      const service = setup();
      service.register([{ id: 'p', label: 'P', disabled: true, children: [] }]);
      service.open();
      await service.execute(service.commands()[0]);
      expect(ids(service)).toEqual([]);
    });

    it('applies hidden to the children', async () => {
      const service = setup();
      service.register([
        {
          id: 'p',
          label: 'P',
          children: [
            { id: 'a', label: 'A', run: noop },
            { id: 'b', label: 'B', hidden: true, run: noop },
          ],
        },
      ]);
      service.open();
      await service.execute(service.commands()[0]);
      expect(labels(service)).toEqual([['Commands', ['A']]]);
    });

    it('follows the registered commands: removing the parent closes its level', async () => {
      const service = setup();
      const remove = service.register(tree());
      service.open();
      await service.execute(service.commands()[0]);
      expect(ids(service)).toEqual(['theme']);
      remove();
      expect(ids(service)).toEqual([]);
      expect(service.sections()).toEqual([]);
    });

    it('does not save parents in the recents, but shows the saved children at the top level', async () => {
      const service = setup();
      service.register(tree());
      service.open();
      const theme = service.commands()[0];
      await service.execute(theme);
      expect(labels(service)[0][0]).toBe('Commands');
      await service.execute(theme.children![0]);
      expect(service.isOpen()).toBe(false);
      service.open();
      expect(labels(service)).toEqual([
        ['Recent', ['Dark']],
        ['Commands', ['Theme', 'Home']],
      ]);
    });

    it('hides the recents of a hidden parent and shows no recents inside a level', async () => {
      const service = setup();
      const hidden = signal(false);
      const list: Command[] = [
        { id: 'p', label: 'P', hidden, children: [{ id: 'a', label: 'A', run: noop }] },
        { id: 'z', label: 'Z', run: noop },
      ];
      service.register(list);
      await service.execute(list[0].children![0]);
      service.open();
      expect(service.sections()[0].label).toBe('Recent');
      hidden.set(true);
      expect(labels(service)).toEqual([['Commands', ['Z']]]);
      hidden.set(false);
      await service.execute(list[0]);
      expect(labels(service)).toEqual([['Commands', ['A']]]);
    });

    it('pauses the async providers inside a level and resumes them at the top level', async () => {
      vi.useFakeTimers();
      const service = setup();
      service.register(tree());
      const search = vi.fn(async () => [{ id: 'r', label: 'Remote', route: '/r' }] as Command[]);
      service.registerProvider({ id: 'p', group: 'Remote', search });
      service.open('a');
      await service.execute(service.commands()[0]);
      service.setQuery('da');
      await vi.advanceTimersByTimeAsync(500);
      expect(search).not.toHaveBeenCalled();
      expect(service.loading()).toBe(false);
      expect(labels(service)).toEqual([['Commands', ['Dark']]]);
      service.back();
      service.setQuery('re');
      await vi.advanceTimersByTimeAsync(100);
      expect(search).toHaveBeenCalledTimes(1);
      expect(labels(service)).toContainEqual(['Remote', ['Remote']]);
    });

    it('explains that only registered commands can have children', async () => {
      const service = setup();
      const fromApi: Command = { id: 'x', label: 'X', children: [] };
      await expect(service.execute(fromApi)).rejects.toThrow('registered commands');
    });
  });

  describe('maxEmptyResults', () => {
    const many = (n: number): Command[] =>
      Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label: `Command ${i}`, run: noop }));
    const count = (service: CommandPaletteService) =>
      service.sections().reduce((total, s) => total + s.items.length, 0);

    it('lists the first 100 by default', () => {
      const service = setup({ recent: false });
      service.register(many(300));
      service.open();
      expect(count(service)).toBe(100);
    });

    it('lists everything with Infinity', () => {
      const service = setup({ recent: false, maxEmptyResults: Infinity });
      service.register(many(300));
      service.open();
      expect(count(service)).toBe(300);
    });

    it('limits the list when the search is empty, in registration order', () => {
      const service = setup({ recent: false, maxEmptyResults: 5 });
      service.register(many(300));
      service.open();
      expect(labels(service)).toEqual([
        ['Commands', ['Command 0', 'Command 1', 'Command 2', 'Command 3', 'Command 4']],
      ]);
    });

    it('does not limit the search: the rest is found by typing', () => {
      const service = setup({ recent: false, maxEmptyResults: 5, maxResults: 50 });
      service.register(many(300));
      service.open('command 299');
      expect(service.sections()[0].items[0].command.id).toBe('c299');
    });

    it('does not count hidden commands or the recents', async () => {
      const service = setup({ maxEmptyResults: 2 });
      const list: Command[] = [{ id: 'h', label: 'Hidden', hidden: true, run: noop }, ...many(10)];
      service.register(list);
      await service.execute(list[5]);
      service.open();
      expect(labels(service)).toEqual([
        ['Recent', ['Command 4']],
        ['Commands', ['Command 0', 'Command 1']],
      ]);
    });

    it('applies inside a sub-palette too', async () => {
      const service = setup({ recent: false, maxEmptyResults: 3 });
      service.register([{ id: 'p', label: 'P', children: many(20) }]);
      service.open();
      await service.execute(service.commands()[0]);
      expect(count(service)).toBe(3);
    });
  });

  describe('custom filter', () => {
    const commands: Command[] = [
      { id: 'a', label: 'Open settings', run: noop },
      { id: 'b', label: 'Settings of the app', run: noop },
      { id: 'c', label: 'Billing', keywords: ['settings'], run: noop },
    ];

    it('replaces the built-in search: only what the filter accepts is shown', () => {
      const filter = vi.fn((query: string, command: Command) =>
        command.label.toLowerCase().startsWith(query.toLowerCase())
          ? { score: 1, indices: Array.from({ length: query.length }, (_, i) => i) }
          : null,
      );
      const service = setup({ filter });
      service.register(commands);
      service.open('set');
      expect(labels(service)).toEqual([['Commands', ['Settings of the app']]]);
      expect(filter).toHaveBeenCalledWith('set', commands[0]);
      const [item] = service.sections()[0].items;
      expect(item.indices).toEqual([0, 1, 2]);
      expect(item.segments).toEqual([
        { text: 'Set', match: true },
        { text: 'tings of the app', match: false },
      ]);
    });

    it('ranks by the score it returns, keeping registration order on ties', () => {
      const scores: Record<string, number> = { a: 1, b: 3, c: 3 };
      const service = setup({
        filter: (_query, command) => ({ score: scores[command.id], indices: [] }),
      });
      service.register(commands);
      service.open('x');
      expect(labels(service)).toEqual([
        ['Commands', ['Settings of the app', 'Billing', 'Open settings']],
      ]);
    });

    it('still applies maxResults and is not used with an empty query', () => {
      const filter = vi.fn(() => ({ score: 1, indices: [] }));
      const service = setup({ filter, maxResults: 2, recent: false });
      service.register(commands);
      service.open();
      expect(filter).not.toHaveBeenCalled();
      expect(service.sections()[0].items).toHaveLength(3);
      service.setQuery('x');
      expect(service.sections()[0].items).toHaveLength(2);
    });

    it('does not filter async provider results', async () => {
      vi.useFakeTimers();
      const service = setup({ filter: () => null });
      service.registerProvider({
        id: 'p',
        group: 'Remote',
        search: async () => [{ id: 'r', label: 'Remote item', route: '/r' }],
      });
      service.open('zzz');
      await vi.advanceTimersByTimeAsync(100);
      expect(labels(service)).toEqual([['Remote', ['Remote item']]]);
    });

    it('uses the built-in fuzzy search by default', () => {
      const service = setup();
      service.register(commands);
      service.open('billing');
      expect(labels(service)).toEqual([['Commands', ['Billing']]]);
      service.setQuery('settings');
      expect(service.sections()[0].items.map((i) => i.command.id)).toContain('c');
    });

    it('finds a command by several words in any order, also across label and keywords', () => {
      const service = setup();
      service.register([
        { id: 's', label: 'Applications — SISAL — Tracking', keywords: ['app', 'log'], run: noop },
        { id: 'o', label: 'Other', keywords: ['app'], run: noop },
      ]);
      const ids = () => service.sections().flatMap((s) => s.items.map((i) => i.command.id));
      service.open('applications sisal');
      expect(ids()).toEqual(['s']);
      service.setQuery('sisal applications');
      expect(ids()).toEqual(['s']);
      service.setQuery('app log tracking sisal');
      expect(ids()).toEqual(['s']);
      service.setQuery('app log tracking nothing');
      expect(ids()).toEqual([]);
    });
  });

  describe('edge cases', () => {
    it('handles zero commands', () => {
      const service = setup();
      expect(service.sections()).toEqual([]);
      service.open('anything');
      expect(service.sections()).toEqual([]);
    });

    it('updates the list when commands are added or removed while open', () => {
      const service = setup();
      service.open();
      const remove = service.register([{ id: 'a', label: 'Alpha', run: noop }]);
      expect(labels(service)).toEqual([['Commands', ['Alpha']]]);
      remove();
      expect(labels(service)).toEqual([]);
    });

    it('hides recents while searching and drops the ones that became disabled', async () => {
      const service = setup();
      const list = signal<Command[]>([
        { id: 'a', label: 'Alpha', run: noop },
        { id: 'b', label: 'Beta', run: noop },
      ]);
      service.register(list);
      await service.execute(list()[0]);
      service.open();
      expect(service.sections()[0].label).toBe('Recent');
      service.setQuery('be');
      expect(service.sections().map((s) => s.label)).not.toContain('Recent');
      service.setQuery('');
      list.set([
        { id: 'a', label: 'Alpha', disabled: true, run: noop },
        { id: 'b', label: 'Beta', run: noop },
      ]);
      expect(service.sections().map((s) => s.label)).not.toContain('Recent');
    });

    it('caps the recents at max, most recent first', async () => {
      const service = setup({ recent: { max: 2 } });
      const commands: Command[] = ['a', 'b', 'c'].map((id) => ({
        id,
        label: id.toUpperCase(),
        run: noop,
      }));
      service.register(commands);
      for (const command of commands) await service.execute(command);
      service.open();
      expect(labels(service)[0]).toEqual(['Recent', ['C', 'B']]);
    });

    it('closes before running a command and propagates its errors', async () => {
      const service = setup();
      service.open();
      const failing: Command = {
        id: 'x',
        label: 'X',
        run: () => {
          throw new Error('boom');
        },
      };
      await expect(service.execute(failing)).rejects.toThrow('boom');
      expect(service.isOpen()).toBe(false);
    });

    it('closing twice and toggling stay consistent', () => {
      const service = setup();
      service.close();
      service.open('a');
      service.open('b');
      expect(service.query()).toBe('b');
      service.close();
      service.close();
      expect(service.isOpen()).toBe(false);
    });

    it('copes with thousands of commands and still respects maxResults', () => {
      const service = setup({ maxResults: 20, recent: false });
      service.register(
        Array.from({ length: 5000 }, (_, i) => ({
          id: `c${i}`,
          label: `Command number ${i}`,
          run: noop,
        })),
      );
      service.open('4999');
      const items = service.sections().flatMap((s) => s.items);
      expect(items.length).toBeGreaterThan(0);
      expect(items.length).toBeLessThanOrEqual(20);
      expect(items[0].command.id).toBe('c4999');
    });

    it('works when localStorage is not available (e.g. SSR)', async () => {
      TestBed.configureTestingModule({ providers: [provideRouter([]), provideCommandPalette()] });
      vi.stubGlobal('localStorage', undefined);
      try {
        const service = TestBed.inject(CommandPaletteService);
        const command: Command = { id: 'a', label: 'Alpha', run: noop };
        service.register([command]);
        await service.execute(command);
        service.open();
        // Nothing can be saved, so recents live in memory only; nothing throws
        expect(labels(service)).toEqual([
          ['Recent', ['Alpha']],
          ['Commands', ['Alpha']],
        ]);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe('async providers', () => {
    function provider(
      impl: CommandProvider['search'],
      extra: Partial<CommandProvider> = {},
    ): CommandProvider {
      return { id: 'customers', group: 'Customers', search: impl, ...extra };
    }

    it('debounces, sets loading and shows results', async () => {
      vi.useFakeTimers();
      const service = setup();
      const search = vi.fn(async (q: string) => [
        { id: `c-${q}`, label: `Customer ${q}`, route: '/c' } as Command,
      ]);
      service.registerProvider(provider(search));
      service.open();
      service.setQuery('a');
      service.setQuery('ad');
      expect(service.loading()).toBe(true);
      await vi.advanceTimersByTimeAsync(99);
      expect(search).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(search).toHaveBeenCalledTimes(1);
      expect(search.mock.calls[0][0]).toBe('ad');
      expect(service.loading()).toBe(false);
      expect(labels(service)).toEqual([['Customers', ['Customer ad']]]);
    });

    it('lists results with the same id once (the last wins)', async () => {
      vi.useFakeTimers();
      const service = setup();
      service.registerProvider(
        provider(async () => [
          { id: 'c', label: 'Acme EU', route: '/c/1' },
          { id: 'c', label: 'Acme US', route: '/c/2' },
        ]),
      );
      service.open('acme');
      await vi.advanceTimersByTimeAsync(100);
      expect(labels(service)).toEqual([['Customers', ['Acme US']]]);
    });

    it('respects minQueryLength and its own debounce', async () => {
      vi.useFakeTimers();
      const service = setup();
      const search = vi.fn(async () => []);
      service.registerProvider(provider(search, { minQueryLength: 3, debounceMs: 10 }));
      service.open('ab');
      await vi.advanceTimersByTimeAsync(50);
      expect(search).not.toHaveBeenCalled();
      expect(service.loading()).toBe(false);
      service.setQuery('abc');
      await vi.advanceTimersByTimeAsync(10);
      expect(search).toHaveBeenCalledTimes(1);
    });

    it('aborts the previous request and ignores its late result', async () => {
      vi.useFakeTimers();
      const service = setup();
      const signals: AbortSignal[] = [];
      const resolvers: ((v: Command[]) => void)[] = [];
      service.registerProvider(
        provider((_q, signal) => {
          signals.push(signal);
          return new Promise<Command[]>((resolve) => resolvers.push(resolve));
        }),
      );
      service.open('one');
      await vi.advanceTimersByTimeAsync(100);
      service.setQuery('two');
      expect(signals[0].aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(100);
      resolvers[1]([{ id: 'new', label: 'New', route: '/' }]);
      resolvers[0]([{ id: 'old', label: 'Old', route: '/' }]);
      await vi.advanceTimersByTimeAsync(0);
      expect(labels(service)).toEqual([['Customers', ['New']]]);
    });

    it('supports observables and errors', async () => {
      vi.useFakeTimers();
      const service = setup();
      const unsubscribe = vi.fn();
      service.registerProvider(
        provider(() => ({
          subscribe(observer) {
            observer.next?.([{ id: 'o', label: 'From observable', route: '/' }]);
            return { unsubscribe };
          },
        })),
      );
      service.registerProvider({
        id: 'broken',
        group: 'Broken',
        search: () => Promise.reject(new Error('API down')),
      });
      service.open('o');
      await vi.advanceTimersByTimeAsync(100);
      expect(labels(service)).toEqual([['Customers', ['From observable']]]);
      expect(service.loading()).toBe(false);
      service.close();
      expect(unsubscribe).toHaveBeenCalled();
    });

    it('cancels everything on close', async () => {
      vi.useFakeTimers();
      const service = setup();
      const search = vi.fn(async () => []);
      service.registerProvider(provider(search));
      service.open('a');
      service.close();
      await vi.advanceTimersByTimeAsync(500);
      expect(search).not.toHaveBeenCalled();
      expect(service.loading()).toBe(false);
    });

    it('survives a provider that throws synchronously', async () => {
      vi.useFakeTimers();
      const service = setup();
      service.registerProvider(
        provider(() => {
          throw new Error('boom');
        }),
      );
      service.open('a');
      await vi.advanceTimersByTimeAsync(100);
      expect(service.loading()).toBe(false);
      expect(service.sections()).toEqual([]);
    });

    it('searches as soon as it is registered while the palette is open', async () => {
      vi.useFakeTimers();
      const service = setup();
      const search = vi.fn(async () => [{ id: 'c1', label: 'Customer', route: '/c' }] as Command[]);
      service.open('cu');
      service.registerProvider(provider(search));
      await vi.advanceTimersByTimeAsync(100);
      expect(search).toHaveBeenCalledTimes(1);
      expect(labels(service)).toEqual([['Customers', ['Customer']]]);
    });

    it('removing a provider drops its results and cancels its request', async () => {
      vi.useFakeTimers();
      const service = setup();
      const search = vi.fn(async () => [{ id: 'c1', label: 'Customer', route: '/c' }] as Command[]);
      const remove = service.registerProvider(provider(search));
      service.open('cu');
      await vi.advanceTimersByTimeAsync(100);
      expect(labels(service)).toEqual([['Customers', ['Customer']]]);
      remove();
      expect(service.sections()).toEqual([]);
      expect(service.loading()).toBe(false);
      service.setQuery('cus');
      await vi.advanceTimersByTimeAsync(500);
      expect(search).toHaveBeenCalledTimes(1);
    });

    it('a provider registered again with the same id replaces the old one', async () => {
      vi.useFakeTimers();
      const service = setup();
      const first = vi.fn(async () => [] as Command[]);
      const second = vi.fn(async () => [] as Command[]);
      service.registerProvider(provider(first));
      service.registerProvider(provider(second));
      service.open('a');
      await vi.advanceTimersByTimeAsync(100);
      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledTimes(1);
    });

    it('does not apply maxResults to provider results', async () => {
      vi.useFakeTimers();
      const service = setup({ maxResults: 1 });
      const items = Array.from({ length: 5 }, (_, i) => ({
        id: `c${i}`,
        label: `Customer ${i}`,
        route: '/c',
      })) as Command[];
      service.registerProvider(provider(async () => items));
      service.open('cu');
      await vi.advanceTimersByTimeAsync(100);
      expect(service.sections()[0].items).toHaveLength(5);
    });
  });

  describe('prefixes', () => {
    const commands: Command[] = [
      { id: 'a', label: 'Save file', group: 'Actions', run: noop },
      { id: 'b', label: 'Settings page', group: 'Pages', route: '/settings' },
      { id: 'c', label: 'Save settings', group: 'Pages', run: noop },
    ];

    it('restricts the list by kind or section and strips the prefix from the search', () => {
      const service = setup({
        prefixes: [
          { prefix: '>', kind: 'action' },
          { prefix: '/', groups: ['Pages'] },
        ],
      });
      service.register(commands);
      service.open('>');
      expect(service.activePrefix()?.prefix).toBe('>');
      expect(labels(service)).toEqual([
        ['Actions', ['Save file']],
        ['Pages', ['Save settings']],
      ]);
      service.setQuery('> sett');
      expect(labels(service)).toEqual([['Pages', ['Save settings']]]);
      service.setQuery('/ save');
      expect(labels(service)).toEqual([['Pages', ['Save settings']]]);
      service.setQuery('save');
      expect(service.activePrefix()).toBeNull();
      expect(service.sections().flatMap((s) => s.items)).toHaveLength(2);
    });

    it('passes the search without the prefix to run()', async () => {
      const run = vi.fn();
      const service = setup({ prefixes: [{ prefix: '>' }] });
      service.register([{ id: 'x', label: 'Do it', run }]);
      service.open('> do');
      await service.execute(service.commands()[0]);
      expect(run).toHaveBeenCalledWith({ query: 'do' });
    });
  });

  describe('hotkey', () => {
    const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init);

    it('runs the command only while the palette is closed, not when disabled or hidden', () => {
      const run = vi.fn();
      const service = setup();
      service.register([
        { id: 'a', label: 'A', hotkey: 'mod+s', run },
        { id: 'b', label: 'B', hotkey: 'ctrl+d', disabled: true, run },
        { id: 'c', label: 'C', hotkey: ['ctrl+h', 'ctrl+j'], hidden: true, run },
      ]);
      expect(service.runHotkey(key({ key: 's', ctrlKey: true }), false)).toBe(true);
      expect(run).toHaveBeenCalledTimes(1);
      expect(service.runHotkey(key({ key: 'd', ctrlKey: true }), false)).toBe(false);
      expect(service.runHotkey(key({ key: 'j', ctrlKey: true }), false)).toBe(false);
      service.open();
      expect(service.runHotkey(key({ key: 's', ctrlKey: true }), false)).toBe(false);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it('opens the palette on the value step of a command with a prompt', async () => {
      const run = vi.fn();
      const service = setup();
      service.register([
        { id: 'rename', label: 'Rename', prompt: 'New name', hotkey: 'mod+r', run },
      ]);
      expect(service.runHotkey(key({ key: 'r', ctrlKey: true }), false)).toBe(true);
      expect(service.isOpen()).toBe(true);
      expect(service.prompt()?.id).toBe('rename');
      service.setQuery('Report');
      await service.execute(service.prompt()!);
      expect(run).toHaveBeenCalledWith({ query: 'Report', value: 'Report' });
    });

    it('ignores an invalid hotkey, logging it once, and keeps the others working', () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const run = vi.fn();
      const service = setup();
      service.register([
        { id: 'bad', label: 'Bad', hotkey: 'ctrl+', run },
        { id: 'good', label: 'Good', hotkey: ['shift+', 'ctrl+g'], run },
      ]);
      expect(service.runHotkey(key({ key: 'x', ctrlKey: true }), false)).toBe(false);
      expect(service.runHotkey(key({ key: 'g', ctrlKey: true }), false)).toBe(true);
      expect(run).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledTimes(2);
      error.mockRestore();
    });

    it('reports an error of a command run by hotkey', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const service = setup();
      service.register([
        { id: 'a', label: 'A', hotkey: 'ctrl+a', run: () => Promise.reject(new Error('x')) },
      ]);
      service.runHotkey(key({ key: 'a', ctrlKey: true }), false);
      await Promise.resolve();
      await Promise.resolve();
      expect(error).toHaveBeenCalledWith(
        'ngx-command-palette: running the command failed',
        expect.any(Error),
      );
      error.mockRestore();
    });

    it('ignores sub-palette parents', () => {
      const service = setup();
      service.register([{ id: 'p', label: 'P', hotkey: 'ctrl+p', children: [] }]);
      expect(service.runHotkey(key({ key: 'p', ctrlKey: true }), false)).toBe(false);
    });
  });

  describe('pinned', () => {
    it('lists pinned commands first while the search is empty, and not again in Recent', async () => {
      const service = setup();
      const pinned = signal(true);
      service.register([
        { id: 'a', label: 'A', run: noop },
        { id: 'b', label: 'B', pinned: () => pinned(), run: noop },
        { id: 'c', label: 'C', pinned: true, hidden: true, run: noop },
      ]);
      service.open();
      expect(labels(service)).toEqual([
        ['Pinned', ['B']],
        ['Commands', ['A', 'B']],
      ]);
      await service.execute(service.commands()[1]);
      service.open();
      expect(labels(service)[0]).toEqual(['Pinned', ['B']]);
      expect(labels(service).some(([l]) => l === 'Recent')).toBe(false);
      pinned.set(false);
      expect(labels(service)[0][0]).toBe('Recent');
      service.setQuery('b');
      expect(labels(service).some(([l]) => l === 'Pinned')).toBe(false);
    });
  });

  describe('prompt', () => {
    it('asks for a value first, ignores an empty one, then runs with it', async () => {
      const run = vi.fn();
      const service = setup();
      service.register([
        { id: 'a', label: 'Go to user', prompt: 'User id…', run },
        { id: 'b', label: 'Other', run: noop },
      ]);
      service.open('go');
      await service.execute(service.commands()[0]);
      expect(run).not.toHaveBeenCalled();
      expect(service.prompt()?.id).toBe('a');
      expect(service.query()).toBe('');
      expect(labels(service)).toEqual([['Commands', ['Go to user']]]);
      await service.execute(service.prompt()!);
      expect(run).not.toHaveBeenCalled();
      expect(service.isOpen()).toBe(true);
      service.setQuery('  42 ');
      await service.execute(service.prompt()!);
      expect(run).toHaveBeenCalledWith({ query: '42', value: '42' });
      expect(service.isOpen()).toBe(false);
      expect(service.prompt()).toBeNull();
    });

    it('goes back from the step, also together with a sub-palette', async () => {
      const service = setup();
      service.register([
        {
          id: 'p',
          label: 'Parent',
          children: [{ id: 'c', label: 'Child', prompt: 'Value', run: noop }],
        },
      ]);
      service.open();
      await service.execute(service.commands()[0]);
      await service.execute(service.path()[0].children[0]);
      expect(service.prompt()?.id).toBe('c');
      expect(service.back()).toBe(true);
      expect(service.prompt()).toBeNull();
      expect(service.path().map((c) => c.id)).toEqual(['p']);
      await service.execute(service.path()[0].children[0]);
      expect(service.back(2)).toBe(true);
      expect(service.path()).toEqual([]);
      expect(service.prompt()).toBeNull();
      expect(service.back()).toBe(false);
    });

    it('passes no value to commands without prompt', async () => {
      const run = vi.fn();
      const service = setup();
      service.register([{ id: 'a', label: 'A', run }]);
      service.open('a');
      await service.execute(service.commands()[0]);
      expect(run).toHaveBeenCalledWith({ query: 'a' });
    });
  });

  describe('dynamic labels', () => {
    it('follows a signal: group, Recent and Pinned headings', async () => {
      const lang = signal<'en' | 'de'>('en');
      const service = setup({
        labels: () =>
          lang() === 'de'
            ? { recent: 'Zuletzt', pinned: 'Angeheftet', defaultGroup: 'Befehle' }
            : {},
      });
      service.register([
        { id: 'a', label: 'Alpha', run: noop },
        { id: 'p', label: 'Pinned one', pinned: true, run: noop },
      ]);
      await service.execute(service.commands()[0]);
      expect(labels(service).map((s) => s[0])).toEqual(['Pinned', 'Recent', 'Commands']);
      lang.set('de');
      expect(labels(service).map((s) => s[0])).toEqual(['Angeheftet', 'Zuletzt', 'Befehle']);
      expect(service.labels().loading).toBe('Loading…');
      lang.set('en');
      lang.set('de');
      lang.set('en');
      expect(labels(service).map((s) => s[0])).toEqual(['Pinned', 'Recent', 'Commands']);
    });

    it('still accepts a static object, merged with the defaults', () => {
      const service = setup({ labels: { recent: 'Zuletzt' } });
      expect(service.labels().recent).toBe('Zuletzt');
      expect(service.labels().empty).toBe(DEFAULT_COMMAND_PALETTE_LABELS.empty);
    });

    it('accepts a plain function with a partial result', () => {
      const service = setup({ labels: () => ({ empty: 'Niente' }) });
      expect(service.labels().empty).toBe('Niente');
      expect(service.labels().back).toBe(DEFAULT_COMMAND_PALETTE_LABELS.back);
    });
  });

  describe('recent.enabled', () => {
    const memory = (initial?: unknown) => {
      const data = new Map<string, string>();
      if (initial) data.set('rr-cp:recent', JSON.stringify(initial));
      return {
        data,
        getItem: vi.fn((k: string) => data.get(k) ?? null),
        setItem: vi.fn((k: string, v: string) => void data.set(k, v)),
        removeItem: vi.fn((k: string) => void data.delete(k)),
      };
    };
    const alpha = { id: 'a', label: 'Alpha', run: noop };
    const beta = { id: 'b', label: 'Beta', run: noop };

    it('off at start: nothing is read, shown or saved', async () => {
      const storage = memory([{ id: 'a', label: 'Alpha' }]);
      const service = setup({ recent: { storage, enabled: false } });
      service.register([alpha, beta]);
      expect(labels(service)).toEqual([['Commands', ['Alpha', 'Beta']]]);
      await service.execute(service.commands()[1]);
      expect(storage.getItem).not.toHaveBeenCalled();
      expect(storage.setItem).not.toHaveBeenCalled();
    });

    it('on to off: the section goes away, new runs are not saved, the stored data stays', async () => {
      const enabled = signal(true);
      const storage = memory();
      const service = setup({ recent: { storage, enabled } });
      service.register([alpha, beta]);
      await service.execute(service.commands()[0]);
      expect(labels(service)[0]).toEqual(['Recent', ['Alpha']]);
      const saved = storage.data.get('rr-cp:recent');
      enabled.set(false);
      expect(labels(service)).toEqual([['Commands', ['Alpha', 'Beta']]]);
      await service.execute(service.commands()[1]);
      expect(storage.data.get('rr-cp:recent')).toBe(saved);
      expect(storage.removeItem).not.toHaveBeenCalled();
    });

    it('off to on: reloads from the storage, without what ran while it was off', async () => {
      const enabled = signal(true);
      const storage = memory();
      const service = setup({ recent: { storage, enabled } });
      service.register([alpha, beta]);
      await service.execute(service.commands()[0]);
      enabled.set(false);
      await service.execute(service.commands()[1]);
      enabled.set(true);
      expect(labels(service)[0]).toEqual(['Recent', ['Alpha']]);
    });

    it('survives several changes in a row, also with the palette open', async () => {
      const enabled = signal(true);
      const service = setup({ recent: { storage: memory(), enabled } });
      service.register([alpha, beta]);
      await service.execute(service.commands()[0]);
      service.open();
      for (const value of [false, true, false, false, true]) {
        enabled.set(value);
        expect(service.isOpen()).toBe(true);
        expect(labels(service)[0][0]).toBe(value ? 'Recent' : 'Commands');
      }
      enabled.set(false);
      enabled.set(true);
      expect(labels(service)[0]).toEqual(['Recent', ['Alpha']]);
    });

    it('accepts a plain boolean and a function', async () => {
      for (const enabled of [false, () => false, true, () => true]) {
        TestBed.resetTestingModule();
        const on = typeof enabled === 'function' ? enabled() : enabled;
        const service = setup({ recent: { storage: memory(), enabled } });
        service.register([alpha]);
        await service.execute(service.commands()[0]);
        expect(labels(service)[0][0]).toBe(on ? 'Recent' : 'Commands');
      }
    });

    it('clearRecent() still empties the storage while it is off', async () => {
      const enabled = signal(true);
      const storage = memory();
      const service = setup({ recent: { storage, enabled } });
      service.register([alpha]);
      await service.execute(service.commands()[0]);
      enabled.set(false);
      service.clearRecent();
      expect(storage.data.has('rr-cp:recent')).toBe(false);
    });

    it('`recent: false` stays off for good', async () => {
      const service = setup({ recent: false });
      service.register([alpha]);
      await service.execute(service.commands()[0]);
      expect(labels(service)[0][0]).toBe('Commands');
    });

    it('does not fail when the storage throws', async () => {
      const boom = () => {
        throw new Error('blocked');
      };
      const enabled = signal(false);
      const service = setup({
        recent: { storage: { getItem: boom, setItem: boom, removeItem: boom }, enabled },
      });
      service.register([alpha]);
      enabled.set(true);
      await service.execute(service.commands()[0]);
      // saving failed, the list stays in memory
      expect(labels(service)[0]).toEqual(['Recent', ['Alpha']]);
      // switching off and on reloads from the (unreadable) storage: empty, no error
      enabled.set(false);
      expect(labels(service)).toEqual([['Commands', ['Alpha']]]);
      enabled.set(true);
      expect(labels(service)).toEqual([['Commands', ['Alpha']]]);
    });

    it('works without any storage (SSR)', async () => {
      const enabled = signal(true);
      TestBed.configureTestingModule({
        providers: [provideRouter([]), provideCommandPalette({ recent: { enabled } })],
      });
      vi.stubGlobal('localStorage', undefined);
      try {
        const service = TestBed.inject(CommandPaletteService);
        service.register([alpha]);
        await service.execute(service.commands()[0]);
        enabled.set(false);
        enabled.set(true);
        expect(() => labels(service)).not.toThrow();
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe('closeOnSelect, closeOnRun and callbacks', () => {
    const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);
    afterEach(() => vi.restoreAllMocks());

    it('closes after running by default', async () => {
      const service = setup();
      service.register([{ id: 'a', label: 'Alpha', run: noop }]);
      service.open();
      await service.execute(service.commands()[0]);
      expect(service.isOpen()).toBe(false);
    });

    it('closeOnSelect: false keeps the palette and the query open, but still records the run', async () => {
      const onRun = vi.fn();
      const service = setup({ closeOnSelect: false, onRun });
      const run = vi.fn();
      service.register([{ id: 'a', label: 'Alpha', run }]);
      service.open('alp');
      await service.execute(service.commands()[0]);
      expect(run).toHaveBeenCalledWith({ query: 'alp' });
      expect(service.isOpen()).toBe(true);
      expect(service.query()).toBe('alp');
      expect(onRun).toHaveBeenCalledTimes(1);
      service.close();
      service.open();
      expect(labels(service)[0]).toEqual(['Recent', ['Alpha']]);
    });

    it('closeOnRun overrides the option in both directions', async () => {
      const service = setup({ closeOnSelect: false });
      service.register([
        { id: 'a', label: 'Alpha', run: noop, closeOnRun: true },
        { id: 'b', label: 'Beta', run: noop },
      ]);
      service.open();
      await service.execute(service.commands()[1]);
      expect(service.isOpen()).toBe(true);
      await service.execute(service.commands()[0]);
      expect(service.isOpen()).toBe(false);

      TestBed.resetTestingModule();
      const other = setup();
      other.register([{ id: 'c', label: 'Gamma', run: noop, closeOnRun: false }]);
      other.open();
      await other.execute(other.commands()[0]);
      expect(other.isOpen()).toBe(true);
    });

    it('sub-palette parents never close it, whatever closeOnRun says', async () => {
      const service = setup();
      service.register([
        {
          id: 'p',
          label: 'Parent',
          closeOnRun: true,
          children: [{ id: 'c', label: 'Child', run: noop }],
        },
      ]);
      service.open();
      await service.execute(service.commands()[0]);
      expect(service.isOpen()).toBe(true);
      expect(service.path().length).toBe(1);
    });

    it('a prompt command that stays open goes back to the list', async () => {
      const run = vi.fn();
      const service = setup({ closeOnSelect: false });
      service.register([{ id: 'n', label: 'New', prompt: 'Name', run }]);
      service.open();
      await service.execute(service.commands()[0]);
      service.setQuery('Doc');
      await service.execute(service.commands()[0]);
      expect(run).toHaveBeenCalledWith({ query: 'Doc', value: 'Doc' });
      expect(service.isOpen()).toBe(true);
      expect(service.prompt()).toBeNull();
      expect(service.query()).toBe('');
    });

    it('onOpen and onClose fire once per transition, with the reason', () => {
      const onOpen = vi.fn();
      const onClose = vi.fn();
      const service = setup({ onOpen, onClose });
      service.close();
      expect(onClose).not.toHaveBeenCalled();
      service.open();
      service.open('x');
      expect(onOpen).toHaveBeenCalledTimes(1);
      service.close();
      expect(onClose).toHaveBeenLastCalledWith('api');
      service.toggle();
      service.toggle();
      expect(onClose).toHaveBeenLastCalledWith('toggle');
      service.open();
      service.closeWith('escape');
      expect(onClose).toHaveBeenLastCalledWith('escape');
      service.open();
      service.closeWith('overlay');
      expect(onClose).toHaveBeenLastCalledWith('overlay');
      expect(onClose).toHaveBeenCalledTimes(4);
    });

    it('closes with reason run and calls onRun after the command, for actions and routes', async () => {
      const order: string[] = [];
      const service = setup({
        onClose: (r) => order.push(`close:${r}`),
        onRun: (c) => order.push(`run:${c.id}`),
      });
      service.register([
        { id: 'a', label: 'Alpha', run: () => void order.push('action') },
        { id: 'r', label: 'Route', route: '/x' },
      ]);
      TestBed.inject(Router).resetConfig([{ path: 'x', children: [] }]);
      service.open();
      await service.execute(service.commands()[0]);
      service.open();
      await service.execute(service.commands()[1]);
      expect(order).toEqual(['close:run', 'action', 'run:a', 'close:run', 'run:r']);
    });

    it('does not call onRun when the command fails', async () => {
      const onRun = vi.fn();
      const service = setup({ onRun });
      service.register([
        {
          id: 'a',
          label: 'Alpha',
          run: () => {
            throw new Error('boom');
          },
        },
      ]);
      await expect(service.execute(service.commands()[0])).rejects.toThrow('boom');
      expect(onRun).not.toHaveBeenCalled();
    });

    it('an error thrown by a callback is reported and does not break the palette', async () => {
      const error = quiet();
      const boom = () => {
        throw new Error('callback');
      };
      const service = setup({ onOpen: boom, onClose: boom, onRun: boom });
      const run = vi.fn();
      service.register([{ id: 'a', label: 'Alpha', run }]);
      expect(() => service.open()).not.toThrow();
      expect(service.isOpen()).toBe(true);
      await service.execute(service.commands()[0]);
      expect(run).toHaveBeenCalled();
      expect(service.isOpen()).toBe(false);
      expect(error).toHaveBeenCalledTimes(3);
    });

    it('a rejected promise returned by a callback is reported too', async () => {
      const error = quiet();
      const service = setup({
        onOpen: () => Promise.reject(new Error('async')) as unknown as void,
      });
      service.open();
      await Promise.resolve();
      await Promise.resolve();
      expect(error).toHaveBeenCalledTimes(1);
    });

    it('callbacks may call back into the service', () => {
      const holder: { service?: CommandPaletteService } = {};
      const service = setup({ onOpen: () => holder.service!.close() });
      holder.service = service;
      service.open();
      expect(service.isOpen()).toBe(false);
    });

    it('works without a DOM (SSR)', () => {
      const onOpen = vi.fn();
      const onClose = vi.fn();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([]),
          provideCommandPalette({ onOpen, onClose }),
          { provide: DOCUMENT, useValue: {} },
        ],
      });
      const service = TestBed.inject(CommandPaletteService);
      expect(() => {
        service.open();
        service.close();
      }).not.toThrow();
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledWith('api');
    });

    it("options can be left out: defaults keep today's behavior", () => {
      const service = setup();
      expect(() => {
        service.open();
        service.close();
      }).not.toThrow();
    });
  });

  describe('sectionOrder', () => {
    const commands: Command[] = [
      { id: 'a', label: 'Alpha', group: 'One', run: noop },
      { id: 'b', label: 'Beta', group: 'Two', run: noop, pinned: true },
      { id: 'c', label: 'Gamma', group: 'Three', run: noop },
    ];
    const names = (service: CommandPaletteService) => service.sections().map((s) => s.label);

    it('keeps the registration order by default', () => {
      const service = setup({ recent: false });
      service.register(commands);
      expect(names(service)).toEqual(['Pinned', 'One', 'Two', 'Three']);
    });

    it('lists the named sections first, by group name or by id; the rest follows', () => {
      const service = setup({ recent: false, sectionOrder: ['Three', 'g:One'] });
      service.register(commands);
      expect(names(service)).toEqual(['Pinned', 'Three', 'One', 'Two']);
    });

    it('Pinned and Recent can be moved by listing them', async () => {
      const service = setup({ sectionOrder: ['Two', 'recent', 'pinned'] });
      service.register(commands);
      await service.execute(service.commands()[0]);
      service.open();
      expect(names(service)).toEqual(['Two', 'Recent', 'Pinned', 'One', 'Three']);
    });

    function setupPlain() {
      TestBed.resetTestingModule();
      const plain = setup({ recent: false });
      plain.register(commands);
      plain.open();
      return plain;
    }

    it('unknown entries are ignored and a search is not reordered', () => {
      const service = setup({ recent: false, sectionOrder: ['Nope', 'Three'] });
      service.register(commands);
      expect(names(service)).toEqual(['Pinned', 'Three', 'One', 'Two']);
      service.setQuery('a');
      const plain = setupPlain();
      plain.setQuery('a');
      expect(names(service)).toEqual(names(plain));
    });

    it('orders async provider sections by id', async () => {
      vi.useFakeTimers();
      const service = setup({ recent: false, sectionOrder: ['p:srv'] });
      service.register(commands);
      service.open();
      service.registerProvider({
        id: 'srv',
        group: 'Server',
        minQueryLength: 0,
        search: async () => [{ id: 's', label: 'Remote', route: '/' }],
      });
      await vi.advanceTimersByTimeAsync(150);
      expect(names(service)).toEqual(['Pinned', 'Server', 'One', 'Two', 'Three']);
    });
  });

  describe('restoreFocus', () => {
    let opener: HTMLButtonElement;
    let other: HTMLButtonElement;
    beforeEach(() => {
      opener = document.body.appendChild(document.createElement('button'));
      other = document.body.appendChild(document.createElement('button'));
      opener.focus();
    });
    afterEach(() => {
      opener.remove();
      other.remove();
      vi.restoreAllMocks();
    });

    it('gives the focus back to the opener by default', () => {
      const service = setup();
      service.open();
      other.focus();
      service.close();
      expect(document.activeElement).toBe(opener);
    });

    it('false does not move the focus', () => {
      const service = setup({ restoreFocus: false });
      service.open();
      other.focus();
      service.close();
      expect(document.activeElement).toBe(other);
    });

    it('a function chooses the element', () => {
      const service = setup({ restoreFocus: () => other });
      service.open();
      service.close();
      expect(document.activeElement).toBe(other);
    });

    it('falls back to the opener when the function returns null or a detached element', () => {
      const detached = document.createElement('button');
      let result: HTMLElement | null = null;
      const service = setup({ restoreFocus: () => result });
      service.open();
      service.close();
      expect(document.activeElement).toBe(opener);
      result = detached;
      other.focus();
      service.open();
      service.close();
      // `other` had the focus when the palette opened, so that is where it goes back to
      expect(document.activeElement).toBe(other);
    });

    it('falls back to the opener and reports it when the function throws', () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const service = setup({
        restoreFocus: () => {
          throw new Error('boom');
        },
      });
      service.open();
      other.focus();
      expect(() => service.close()).not.toThrow();
      expect(document.activeElement).toBe(opener);
      expect(error).toHaveBeenCalledTimes(1);
    });

    it('the function is only called on close, and onClose still fires', () => {
      const fn = vi.fn(() => other);
      const onClose = vi.fn();
      const service = setup({ restoreFocus: fn, onClose });
      service.open();
      expect(fn).not.toHaveBeenCalled();
      service.close();
      expect(fn).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledWith('api');
    });

    it('works without a DOM (SSR) with a function', () => {
      TestBed.configureTestingModule({
        providers: [
          provideRouter([]),
          provideCommandPalette({ restoreFocus: () => null }),
          { provide: DOCUMENT, useValue: {} },
        ],
      });
      const service = TestBed.inject(CommandPaletteService);
      expect(() => {
        service.open();
        service.close();
      }).not.toThrow();
    });
  });

  describe('closeOnBack', () => {
    const tick = () => new Promise((resolve) => setTimeout(resolve, 30));
    afterEach(() => vi.restoreAllMocks());

    it('is off by default: the history is not touched', () => {
      const service = setup();
      const push = vi.spyOn(history, 'pushState');
      const back = vi.spyOn(history, 'back');
      service.open();
      service.close();
      expect(push).not.toHaveBeenCalled();
      expect(back).not.toHaveBeenCalled();
    });

    it('back closes the palette with the reason back and leaves the page where it was', async () => {
      const onClose = vi.fn();
      const service = setup({ closeOnBack: true, onClose });
      const length = history.length;
      const url = location.href;
      service.open();
      expect(history.length).toBe(length + 1);
      history.back();
      await tick();
      expect(service.isOpen()).toBe(false);
      expect(onClose).toHaveBeenCalledWith('back');
      expect(location.href).toBe(url);
    });

    it('closing another way removes the entry it added, once', async () => {
      const service = setup({ closeOnBack: true });
      service.open();
      service.open('again');
      const back = vi.spyOn(history, 'back');
      service.closeWith('escape');
      service.close();
      expect(back).toHaveBeenCalledTimes(1);
      await tick();
    });

    it('a command that navigates leaves the entry marked, and going back skips it', async () => {
      const service = setup({ closeOnBack: true });
      service.open();
      await service.execute({
        id: 'go',
        label: 'Go',
        run: () => history.pushState({}, '', '#elsewhere'),
      });
      expect(location.hash).toBe('#elsewhere');
      const back = vi.spyOn(history, 'back');
      history.back();
      await tick();
      // landed on the skipped entry, which goes back once more by itself
      expect(back).toHaveBeenCalledTimes(2);
      await tick();
      expect(location.hash).toBe('');
    });

    it('a command that does not navigate removes the entry after a moment', async () => {
      const service = setup({ closeOnBack: true });
      service.open();
      const back = vi.spyOn(history, 'back');
      await service.execute({ id: 'x', label: 'X', run: () => undefined });
      expect(back).not.toHaveBeenCalled();
      await new Promise((resolve) => setTimeout(resolve, 450));
      expect(back).toHaveBeenCalledTimes(1);
      await tick();
    });
  });
});
