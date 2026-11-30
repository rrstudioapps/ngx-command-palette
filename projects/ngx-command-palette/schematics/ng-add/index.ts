// SPDX-License-Identifier: MIT
// © 2026 rrstudio — ngx-command-palette

import { callRule, type Rule, type SchematicContext, type Tree } from '@angular-devkit/schematics';
import { addRootProvider, readWorkspace } from '@schematics/angular/utility';
import {
  NgModuleProjectError,
  PACKAGE_NAME,
  planSetup,
  UnsupportedProjectError,
} from './root-component';
import type { Schema } from './schema';

const DEFAULT_SHORTCUT = 'mod+k';
const README = 'https://github.com/rrstudioapps/ngx-command-palette#quick-start-5-minutes';

const MANUAL_STEPS = `Add the palette by hand, in two steps:
  1. In your application config, add the provider:
       providers: [provideCommandPalette()]   // import { provideCommandPalette } from '${PACKAGE_NAME}'
  2. In your root component, add CommandPaletteComponent to "imports" and <rr-command-palette />
     at the end of its template.
More details: ${README}`;

const MANUAL_STEPS_NGMODULE = `Add the palette by hand, in two steps:
  1. In your AppModule (or the module that declares the root component), add the provider and the
     standalone component:
       providers: [provideCommandPalette()],   // import { provideCommandPalette } from '${PACKAGE_NAME}'
       imports: [CommandPaletteComponent],     // import { CommandPaletteComponent } from '${PACKAGE_NAME}'
  2. Add <rr-command-palette /> at the end of the template of your root component.
More details: ${README}`;

const USAGE = `Press ⌘K / Ctrl+K to open the palette. Register commands from any component:

  import { injectCommands } from '${PACKAGE_NAME}';

  constructor() {
    injectCommands([
      { id: 'home', label: 'Home', group: 'Navigation', route: '/' },
      { id: 'logout', label: 'Log out', run: () => this.auth.logout() },
    ]);
  }`;

/** The options of `provideCommandPalette()`: only what differs from the defaults. */
function providerArguments(options: Schema): string {
  const entries: string[] = [];
  if (options.routes) entries.push('routes: true');
  const shortcut = options.shortcut?.trim();
  if (shortcut && shortcut !== DEFAULT_SHORTCUT) {
    entries.push(`shortcut: '${shortcut.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`);
  }
  return entries.length ? `{ ${entries.join(', ')} }` : '';
}

/** Runs a rule and waits for the resulting tree. */
function run(rule: Rule, tree: Tree, context: SchematicContext): Promise<Tree> {
  return new Promise((resolve, reject) => {
    let result = tree;
    callRule(rule, tree, context).subscribe({
      next: (next) => (result = next),
      error: reject,
      complete: () => resolve(result),
    });
  });
}

async function mainFilePath(tree: Tree, requested: string | undefined): Promise<[string, string]> {
  const workspace = await readWorkspace(tree);
  const applications = [...workspace.projects].filter(
    ([, item]) => item.extensions['projectType'] === 'application',
  );
  let name = requested;
  if (!name) {
    if (applications.length !== 1) {
      throw new UnsupportedProjectError(
        'the workspace has no single application: pass one with --project <name>',
      );
    }
    name = applications[0][0];
  }
  const project = workspace.projects.get(name);
  if (!project) throw new UnsupportedProjectError(`the project "${name}" does not exist`);
  if (project.extensions['projectType'] !== 'application') {
    throw new UnsupportedProjectError(`the project "${name}" is not an application`);
  }
  const build = project.targets.get('build')?.options ?? {};
  const main = build['browser'] ?? build['main'];
  if (typeof main !== 'string') {
    throw new UnsupportedProjectError(
      `the project "${name}" has no browser or main entry in its build target`,
    );
  }
  return [name, main.startsWith('/') ? main : `/${main}`];
}

/**
 * `ng add @rrstudioapps/ngx-command-palette`: adds `provideCommandPalette()` to the application config and
 * `<rr-command-palette />` to the root component of a standalone application. Everything is worked out and
 * applied on a copy of the tree: a project it does not recognise is left exactly as it was.
 */
export function ngAdd(options: Schema): Rule {
  return async (tree, context) => {
    const { logger } = context;
    try {
      const [project, mainPath] = await mainFilePath(tree, options.project);
      const plan = planSetup(tree, mainPath);
      const work = tree.branch();

      if (plan.providerPresent) {
        logger.info('provideCommandPalette() is already configured: left as it is.');
      } else {
        await run(
          addRootProvider(
            project,
            ({ code, external }) =>
              code`${external('provideCommandPalette', PACKAGE_NAME)}(${providerArguments(options)})`,
          ),
          work,
          context,
        );
      }
      for (const [path, content] of plan.files) work.overwrite(path, content);
      if (plan.componentPresent)
        logger.info('The root component already has the palette: left as it is.');

      logger.info(USAGE);
      return work;
    } catch (error) {
      if (
        !(error instanceof UnsupportedProjectError) &&
        !(error instanceof Error && error.name === 'SchematicsException')
      ) {
        throw error;
      }
      logger.warn(
        `Could not set up the palette automatically: ${error.message}. Nothing was changed.`,
      );
      logger.info(error instanceof NgModuleProjectError ? MANUAL_STEPS_NGMODULE : MANUAL_STEPS);
      logger.info(USAGE);
      return tree;
    }
  };
}
