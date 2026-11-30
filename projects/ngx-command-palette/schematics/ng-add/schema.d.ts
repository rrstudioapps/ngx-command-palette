// SPDX-License-Identifier: MIT
// © 2026 rrstudio — ngx-command-palette

/** Options of the `ng-add` schematic (see `schema.json`). */
export interface Schema {
  /** Application of the workspace to set up. */
  project?: string;
  /** Build a command for every route of the router configuration. Default: `false`. */
  routes?: boolean;
  /** Keyboard shortcut that toggles the palette. Default: `'mod+k'`. */
  shortcut?: string;
}
