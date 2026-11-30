# Migrating from @ngxpert/cmdk or @ngneat/cmdk

[`@ngxpert/cmdk`](https://www.npmjs.com/package/@ngxpert/cmdk) (formerly `@ngneat/cmdk`) is a port of the React
[cmdk](https://cmdk.paco.me) library: a **headless** set of components (`<cmdk-command>`, `cmdkInput`, `cmdkItem`, …)
that you assemble into your own command menu. ngx-command-palette is a **complete, data-driven palette**: you describe
commands as objects and the library renders the dialog, binds the shortcut, filters and handles focus.

Both approaches are valid. This page helps you decide, and maps the concepts if you switch.

## At a glance

|                         | @ngxpert/cmdk 3.x                                           | ngx-command-palette                                                    |
| ----------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------- |
| Model                   | Headless components in your template                        | Commands as data (`Command[]` or a signal), one `<rr-command-palette>` |
| Dialog, overlay, ⌘K     | You build them (e.g. with CDK Overlay)                      | Built in (`shortcut: 'mod+k'`, Esc, click outside, focus trap)         |
| Filtering               | Substring by default, custom `filter` input                 | Fuzzy with ranking and highlighting, custom `filter` option            |
| Async results           | You fetch, set `loading`, render items                      | `injectCommandProvider` with debounce, cancellation and loading state  |
| Nested pages            | You manage a `pages` stack and keyboard handling            | `children` on a command (sub-palettes, Backspace to go back)           |
| Recents, pinned, routes | Not included                                                | Built in (`recent`, `pinned`, `routes: true`)                          |
| Styling                 | Unstyled, drop-in stylesheets                               | Styled, themeable with `--rr-cp-*` CSS variables, light/dark           |
| Dependencies            | `@angular/cdk`, `@ngneat/overview`, `@ngneat/until-destroy` | None besides Angular (and `tslib`)                                     |
| Angular                 | `>=18` (last release June 2024)                             | 21 and 22, tested on both in CI; signals, zoneless, SSR-safe           |

**Stay on cmdk** if your menu is not a ⌘K palette (for example an inline combobox inside a popover) or if you need to
own every element of the markup. **Switch** if you are building the classic "search everything, run anything" palette
and would rather not maintain the dialog, shortcut, filtering, async and accessibility code yourself.

## Concept mapping

| cmdk                                                    | ngx-command-palette                                                                        |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `<cmdk-command>` inside your own dialog/overlay         | `<rr-command-palette />` placed once in the root component                                 |
| Your ⌘K listener that toggles the dialog                | `provideCommandPalette({ shortcut: 'mod+k' })` (default), `CommandPaletteService.toggle()` |
| `<input cmdkInput />`                                   | Built in; placeholder from `labels.placeholder`                                            |
| `<cmdk-group label="…">`                                | `group: '…'` on each command                                                               |
| `<button cmdkItem (selected)="…">Label</button>`        | `{ id, label, run: () => … }` or `{ id, label, route: '/path' }`                           |
| `[value]` on an item                                    | `id` (stable, used for recents) and `keywords` for extra search terms                      |
| `[disabled]` on an item                                 | `disabled: true`                                                                           |
| `*cmdkEmpty`                                            | `labels.empty`, or `<ng-template rrCommandEmpty let-query>`                                |
| `*cmdkLoader` + `[loading]`                             | Automatic while an async provider is searching (`labels.loading`)                          |
| `<cmdk-separator>`                                      | Sections are separated automatically; order them with `sectionOrder`                       |
| `[filter]` on `<cmdk-command>`                          | `filter: (query, command) => { score, indices } \| null` (`matchCommand` is the default)   |
| `[loop]`                                                | Not needed: ↑ ↓, Home / End, Ctrl+N / Ctrl+P are built in                                  |
| `(valueChanged)`                                        | `onRun(command)`, or read the `query` / `sections` signals of `CommandPaletteService`      |
| Nested pages (`pages` array, Backspace handling)        | `children: Command[]` on a command                                                         |
| Custom item markup (`<button cmdkItem>` with your HTML) | `<ng-template rrCommandItem let-command let-segments="segments">`                          |
| Drop-in stylesheet / your CSS on `.cmdk-*`              | CSS variables on `.rr-cp` (`--rr-cp-bg`, `--rr-cp-accent`, …)                              |

## Example

Before (cmdk, simplified; the dialog and the ⌘K listener are extra code not shown):

```html
<cmdk-command>
  <input cmdkInput placeholder="Type a command…" />
  <div *cmdkEmpty>No results found.</div>
  <cmdk-list>
    <cmdk-group label="Navigation">
      <button cmdkItem (selected)="go('/')">Home</button>
      <button cmdkItem (selected)="go('/settings')">Settings</button>
    </cmdk-group>
    <cmdk-group label="Actions">
      <button cmdkItem (selected)="toggleTheme()">Toggle theme</button>
    </cmdk-group>
  </cmdk-list>
</cmdk-command>
```

After:

```ts
// app.config.ts
providers: [
  provideRouter(routes),
  provideCommandPalette({ labels: { placeholder: 'Type a command…' } }),
];

// app.ts
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, CommandPaletteComponent],
  template: `<router-outlet /><rr-command-palette />`,
})
export class App {
  constructor() {
    injectCommands([
      { id: 'home', label: 'Home', group: 'Navigation', route: '/' },
      { id: 'settings', label: 'Settings', group: 'Navigation', route: '/settings' },
      { id: 'theme', label: 'Toggle theme', group: 'Actions', run: () => this.toggleTheme() },
    ]);
  }
}
```

Then remove `@ngxpert/cmdk` (and `@ngneat/overview` / `@ngneat/until-destroy` if nothing else uses them), your ⌘K
listener and the overlay wrapper.

## Steps

1. `npm install @rrstudioapps/ngx-command-palette` and `npm uninstall @ngxpert/cmdk`.
2. Add `provideCommandPalette()` to `app.config.ts`, and `<rr-command-palette />` to the root component template.
3. Turn each `cmdkItem` into a command object; register static ones in the root component with `injectCommands`, and
   page-specific ones in the page component (they are removed when it is destroyed).
4. Replace loading/fetch code with an `injectCommandProvider` per data source.
5. Map your styles to the [CSS variables](../README.md#theming); the README has ready-made mappings for Angular
   Material, PrimeNG and Bootstrap.

See the [README](../README.md) for the full API, or [`llms.txt`](../llms.txt) for a compact reference.
