// SPDX-License-Identifier: MIT
// © 2026 rrstudio — ngx-command-palette

import { SchematicTestRunner, type UnitTestTree } from '@angular-devkit/schematics/testing';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Schema } from './schema';

// The compiled schematic, as the CLI runs it (`npm run test:schematics` builds it first)
const collection = resolve(__dirname, '../../../../out-tsc/schematics/collection.json');
const runner = new SchematicTestRunner('@rrstudioapps/ngx-command-palette', collection);
const PACKAGE = '@rrstudioapps/ngx-command-palette';

async function workspace(app: Record<string, unknown> = {}): Promise<UnitTestTree> {
  const base = { name: 'ws', newProjectRoot: 'projects', version: '22.0.0' };
  let tree = await runner.runExternalSchematic('@schematics/angular', 'workspace', base);
  tree = await runner.runExternalSchematic(
    '@schematics/angular',
    'application',
    { name: 'app', projectRoot: '', routing: true, style: 'css', ...app },
    tree,
  );
  return tree;
}

function add(tree: UnitTestTree, options: Schema = {}): Promise<UnitTestTree> {
  return runner.runSchematic('ng-add', { project: 'app', ...options }, tree);
}

/** Every file with its content (as base64: the workspace has binary files). */
function snapshot(tree: UnitTestTree): (string | undefined)[][] {
  return tree.files.map((file) => [file, tree.read(file)?.toString('base64')]);
}

function logs(): string[] {
  const lines: string[] = [];
  runner.logger.subscribe((entry) => lines.push(entry.message));
  return lines;
}

const component = (tree: UnitTestTree) => tree.readText('/src/app/app.ts');
const config = (tree: UnitTestTree) => tree.readText('/src/app/app.config.ts');

describe('ng-add', () => {
  let lines: string[];
  beforeEach(() => {
    lines = logs();
  });

  describe('standalone application with a template file', () => {
    it('adds the provider, the import and the selector', async () => {
      const tree = await add(await workspace());
      expect(config(tree)).toContain(`import { provideCommandPalette } from '${PACKAGE}';`);
      expect(config(tree)).toMatch(/provideCommandPalette\(\)/);
      expect(component(tree)).toContain(`import { CommandPaletteComponent } from '${PACKAGE}';`);
      expect(component(tree)).toMatch(/imports: \[RouterOutlet, CommandPaletteComponent\]/);
      const html = tree.readText('/src/app/app.html');
      expect(html.trimEnd().endsWith('<rr-command-palette />')).toBe(true);
      expect(html).toContain('<router-outlet />');
    });

    it('writes routes and a custom shortcut only when they are chosen', async () => {
      const tree = await add(await workspace(), { routes: true, shortcut: 'ctrl+shift+p' });
      expect(config(tree)).toContain(
        `provideCommandPalette({ routes: true, shortcut: 'ctrl+shift+p' })`,
      );
    });

    it('does not write the default shortcut and escapes quotes', async () => {
      const plain = await add(await workspace(), { shortcut: 'mod+k', routes: false });
      expect(config(plain)).toMatch(/provideCommandPalette\(\)/);
      const quoted = await add(await workspace(), { shortcut: "it's" });
      expect(config(quoted)).toContain(`shortcut: 'it\\'s'`);
    });

    it('shows how to register commands at the end', async () => {
      await add(await workspace());
      expect(lines.join('\n')).toContain('injectCommands([');
    });

    it('is idempotent', async () => {
      const once = await add(await workspace());
      const before = snapshot(once);
      const twice = await add(once, { routes: true });
      expect(snapshot(twice)).toEqual(before);
      expect(config(twice).match(/provideCommandPalette\(/g)).toHaveLength(1);
      expect(component(twice).match(/CommandPaletteComponent/g)).toHaveLength(2);
      expect(twice.readText('/src/app/app.html').match(/<rr-command-palette/g)).toHaveLength(1);
    });

    it('completes a project that has only part of the setup', async () => {
      const start = await workspace();
      start.overwrite('/src/app/app.html', '<router-outlet />\n<rr-command-palette />\n');
      const tree = await add(start);
      expect(tree.readText('/src/app/app.html').match(/<rr-command-palette/g)).toHaveLength(1);
      expect(component(tree)).toContain('CommandPaletteComponent');
      expect(config(tree)).toContain('provideCommandPalette()');
    });
  });

  describe('standalone application with an inline template', () => {
    it('adds the selector at the end of the template', async () => {
      const tree = await add(await workspace({ inlineTemplate: true }));
      const text = component(tree);
      expect(text).toContain(`import { CommandPaletteComponent } from '${PACKAGE}';`);
      expect(text).toMatch(/imports: \[RouterOutlet, CommandPaletteComponent\]/);
      expect(text).toMatch(/<router-outlet \/>[\s\S]*<rr-command-palette \/>\s*`/);
      expect(text.match(/<rr-command-palette/g)).toHaveLength(1);
    });

    it('handles a single-quoted one-line template and a missing imports array', async () => {
      const start = await workspace();
      start.overwrite(
        '/src/app/app.ts',
        `import { Component } from '@angular/core';

@Component({
  selector: 'app-root',
  template: '<h1>Hi</h1>',
})
export class App {}
`,
      );
      const tree = await add(start);
      const text = component(tree);
      expect(text).toContain(`template: '<h1>Hi</h1><rr-command-palette />'`);
      expect(text).toContain('imports: [CommandPaletteComponent]');
    });

    it('merges into an existing import of the package', async () => {
      const start = await workspace();
      start.overwrite(
        '/src/app/app.ts',
        `import { Component } from '@angular/core';
import { injectCommands } from '${PACKAGE}';

@Component({
  selector: 'app-root',
  imports: [
    A,
    B,
  ],
  template: '<main></main>',
})
export class App {}
`,
      );
      const text = component(await add(start));
      expect(text).toContain(
        `import { injectCommands, CommandPaletteComponent } from '${PACKAGE}';`,
      );
      expect(text).toMatch(/B,\n {4}CommandPaletteComponent,\n {2}\]/);
    });
  });

  describe('standalone application with the config inline in main.ts', () => {
    it('adds the provider to bootstrapApplication', async () => {
      const start = await workspace();
      start.overwrite(
        '/src/main.ts',
        `import { bootstrapApplication } from '@angular/platform-browser';
import { App } from './app/app';

bootstrapApplication(App, { providers: [] }).catch((err) => console.error(err));
`,
      );
      const tree = await add(start, { routes: true });
      expect(tree.readText('/src/main.ts')).toContain('provideCommandPalette({ routes: true })');
      expect(component(tree)).toContain('CommandPaletteComponent');
    });
  });

  describe('projects it does not recognise', () => {
    const MANUAL = 'Add the palette by hand';

    async function expectUntouched(start: UnitTestTree, reason: RegExp): Promise<void> {
      const before = snapshot(start);
      const tree = await add(start);
      expect(snapshot(tree)).toEqual(before);
      const output = lines.join('\n');
      expect(output).toMatch(reason);
      expect(output).toContain(MANUAL);
      expect(output).toContain('provideCommandPalette()');
      expect(output).toContain('<rr-command-palette />');
    }

    it('leaves an NgModule application alone and explains the AppModule steps', async () => {
      await expectUntouched(await workspace({ standalone: false }), /NgModule-based/);
      expect(lines.join('\n')).toContain('In your AppModule');
    });

    it('leaves the project alone when the root component has an unsupported template', async () => {
      const start = await workspace();
      start.overwrite(
        '/src/app/app.ts',
        `import { Component } from '@angular/core';
const html = '<p></p>';
@Component({ selector: 'app-root', template: html })
export class App {}
`,
      );
      await expectUntouched(start, /not a plain string/);
    });

    it('does not edit the config when the root component cannot be edited', async () => {
      const start = await workspace();
      start.overwrite(
        '/src/app/app.ts',
        `import { Component } from '@angular/core';
const imports = [];
@Component({ selector: 'app-root', imports, templateUrl: './app.html' })
export class App {}
`,
      );
      const tree = await add(start);
      expect(config(tree)).not.toContain('provideCommandPalette');
      expect(tree.readText('/src/app/app.html')).not.toContain('rr-command-palette');
    });

    it('rejects a library project', async () => {
      const start = await runner.runExternalSchematic('@schematics/angular', 'workspace', {
        name: 'ws',
        newProjectRoot: 'projects',
        version: '22.0.0',
      });
      const withLib = await runner.runExternalSchematic(
        '@schematics/angular',
        'library',
        { name: 'lib' },
        start,
      );
      const tree = await runner.runSchematic('ng-add', { project: 'lib' }, withLib);
      expect(lines.join('\n')).toContain('is not an application');
      expect(snapshot(tree)).toEqual(snapshot(withLib));
    });

    it('asks for --project when there is no single application', async () => {
      const start = await workspace();
      const two = await runner.runExternalSchematic(
        '@schematics/angular',
        'application',
        { name: 'other', projectRoot: 'projects/other' },
        start,
      );
      await runner.runSchematic('ng-add', {}, two);
      expect(lines.join('\n')).toContain('--project');
    });
  });

  it('picks the only application when no project is given', async () => {
    const tree = await runner.runSchematic('ng-add', {}, await workspace());
    expect(config(tree)).toContain('provideCommandPalette()');
  });
});
