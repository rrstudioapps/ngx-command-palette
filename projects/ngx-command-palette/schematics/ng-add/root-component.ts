// SPDX-License-Identifier: MIT
// © 2026 rrstudio — ngx-command-palette

import type { Tree } from '@angular-devkit/schematics';
import { posix } from 'node:path';
import ts from 'typescript';

export const PACKAGE_NAME = '@rrstudioapps/ngx-command-palette';
const COMPONENT = 'CommandPaletteComponent';
const SELECTOR = 'rr-command-palette';

/** The project does not have a structure the schematic can edit safely: nothing is changed. */
export class UnsupportedProjectError extends Error {}

/** An NgModule-based app: the manual steps are different (AppModule instead of the application config). */
export class NgModuleProjectError extends UnsupportedProjectError {}

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** What the schematic is going to do, worked out before anything is written. */
export interface SetupPlan {
  /** `provideCommandPalette` is already in the application config. */
  readonly providerPresent: boolean;
  /** New text of every file to change (the root component and, maybe, its template file). */
  readonly files: ReadonlyMap<string, string>;
  /** Everything was already in place. */
  readonly componentPresent: boolean;
}

function readText(tree: Tree, path: string): string | null {
  return tree.read(path)?.toString('utf-8') ?? null;
}

function parse(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
}

function applyEdits(text: string, edits: readonly TextEdit[]): string {
  return [...edits]
    .sort((a, b) => b.start - a.start)
    .reduce((acc, edit) => acc.slice(0, edit.start) + edit.text + acc.slice(edit.end), text);
}

function find<T extends ts.Node>(root: ts.Node, test: (node: ts.Node) => node is T): T | null {
  let found: T | null = null;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (test(node)) found = node;
    else ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

/** Resolves a relative import (`./app/app`) to an existing `.ts` file of the tree. */
function resolveModule(tree: Tree, fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = posix.join(posix.dirname(fromFile), specifier);
  return [`${base}.ts`, posix.join(base, 'index.ts')].find((path) => tree.exists(path)) ?? null;
}

/** Where an identifier imported from a relative module is declared: file and exported name. */
function resolveImport(
  tree: Tree,
  source: ts.SourceFile,
  local: string,
): { file: string; name: string } | null {
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const element = bindings.elements.find((item) => item.name.text === local);
    if (!element) continue;
    const file = resolveModule(tree, source.fileName, statement.moduleSpecifier.text);
    return file ? { file, name: (element.propertyName ?? element.name).text } : null;
  }
  return null;
}

function bootstrapCall(source: ts.SourceFile): ts.CallExpression | null {
  return find(
    source,
    (node): node is ts.CallExpression =>
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'bootstrapApplication',
  );
}

/** The file with the application config, when `bootstrapApplication(App, appConfig)` imports it. */
function appConfigFile(tree: Tree, main: ts.SourceFile, call: ts.CallExpression): string | null {
  const arg = call.arguments[1];
  return arg && ts.isIdentifier(arg) ? (resolveImport(tree, main, arg.text)?.file ?? null) : null;
}

export function hasProvider(tree: Tree, mainPath: string): boolean {
  const main = parse(mainPath, readText(tree, mainPath) ?? '');
  const call = bootstrapCall(main);
  const files = [mainPath, call ? appConfigFile(tree, main, call) : null];
  return files.some(
    (file) => file && /\bprovideCommandPalette\s*\(/.test(readText(tree, file) ?? ''),
  );
}

function findClass(source: ts.SourceFile, name: string): ts.ClassDeclaration | null {
  return (
    source.statements.find(
      (node): node is ts.ClassDeclaration =>
        ts.isClassDeclaration(node) && node.name?.text === name,
    ) ?? null
  );
}

function componentMetadata(klass: ts.ClassDeclaration): ts.ObjectLiteralExpression | null {
  for (const decorator of ts.getDecorators(klass) ?? []) {
    const call = decorator.expression;
    if (
      ts.isCallExpression(call) &&
      ts.isIdentifier(call.expression) &&
      call.expression.text === 'Component' &&
      call.arguments[0] &&
      ts.isObjectLiteralExpression(call.arguments[0])
    ) {
      return call.arguments[0];
    }
  }
  return null;
}

/** The `name: value` entry of an object literal; throws when it is written in a form we cannot edit. */
function property(literal: ts.ObjectLiteralExpression, name: string): ts.PropertyAssignment | null {
  const item = literal.properties.find(
    (entry) =>
      entry.name &&
      (ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name)) &&
      entry.name.text === name,
  );
  if (!item) return null;
  if (!ts.isPropertyAssignment(item)) {
    throw new UnsupportedProjectError(
      `"${name}" of the root component is not a plain "${name}: value" entry`,
    );
  }
  return item;
}

function lineIndent(text: string, position: number): string {
  const lineStart = text.lastIndexOf('\n', position - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))?.[0] ?? '';
}

/** Edit that adds the palette selector at the end of an inline template, or `null` when present. */
function inlineTemplateEdit(text: string, node: ts.Node): TextEdit | null {
  const contentStart = node.getStart() + 1;
  const raw = text.slice(contentStart, node.getEnd() - 1);
  if (raw.includes(SELECTOR)) return null;
  const end = contentStart + raw.trimEnd().length;
  const tag = `<${SELECTOR} />`;
  const insert = raw.includes('\n') ? `\n${lineIndent(text, end)}${tag}` : tag;
  return { start: end, end, text: insert };
}

function importsEdit(
  text: string,
  literal: ts.ObjectLiteralExpression,
  local: string,
): TextEdit | null {
  const existing = property(literal, 'imports');
  if (!existing) {
    const last = literal.properties[literal.properties.length - 1];
    if (!last) throw new UnsupportedProjectError('the root component has no metadata to edit');
    const indent = lineIndent(text, last.getStart());
    return { start: last.getEnd(), end: last.getEnd(), text: `,\n${indent}imports: [${local}]` };
  }
  const array = existing.initializer;
  if (!ts.isArrayLiteralExpression(array)) {
    throw new UnsupportedProjectError(
      'the "imports" of the root component is not an array literal',
    );
  }
  if (array.elements.some((item) => ts.isIdentifier(item) && item.text === local)) return null;
  const last = array.elements[array.elements.length - 1];
  if (!last) return { start: array.getStart() + 1, end: array.getStart() + 1, text: local };
  const multiline = text.slice(array.getStart(), array.getEnd()).includes('\n');
  const separator = multiline ? `,\n${lineIndent(text, last.getStart())}` : ', ';
  return { start: last.getEnd(), end: last.getEnd(), text: `${separator}${local}` };
}

/** Edit that makes `CommandPaletteComponent` available in the file; the local name is the second item. */
function importStatementEdit(source: ts.SourceFile): [TextEdit | null, string] {
  let last: ts.ImportDeclaration | null = null;
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    last = statement;
    const bindings = statement.importClause?.namedBindings;
    if (
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== PACKAGE_NAME ||
      statement.importClause?.isTypeOnly ||
      !bindings ||
      !ts.isNamedImports(bindings)
    ) {
      continue;
    }
    const present = bindings.elements.find(
      (item) => (item.propertyName ?? item.name).text === COMPONENT,
    );
    if (present) return [null, present.name.text];
    const tail = bindings.elements[bindings.elements.length - 1];
    if (tail)
      return [{ start: tail.getEnd(), end: tail.getEnd(), text: `, ${COMPONENT}` }, COMPONENT];
  }
  const line = `import { ${COMPONENT} } from '${PACKAGE_NAME}';`;
  const edit = last
    ? { start: last.getEnd(), end: last.getEnd(), text: `\n${line}` }
    : { start: 0, end: 0, text: `${line}\n\n` };
  return [edit, COMPONENT];
}

/**
 * Works out the changes to the root component (`<rr-command-palette />` in the template and
 * `CommandPaletteComponent` in its imports) without writing anything. Throws
 * `UnsupportedProjectError` when the structure is not the one `ng new` generates.
 */
export function planSetup(tree: Tree, mainPath: string): SetupPlan {
  const mainText = readText(tree, mainPath);
  if (mainText === null) throw new UnsupportedProjectError(`${mainPath} does not exist`);
  const main = parse(mainPath, mainText);
  const call = bootstrapCall(main);
  if (!call) {
    if (/\bbootstrapModule\b/.test(mainText)) {
      throw new NgModuleProjectError('the app is NgModule-based');
    }
    throw new UnsupportedProjectError(`${mainPath} has no bootstrapApplication() call`);
  }
  const rootArg = call.arguments[0];
  if (!rootArg || !ts.isIdentifier(rootArg)) {
    throw new UnsupportedProjectError(
      'the root component is not passed to bootstrapApplication() by name',
    );
  }

  const imported = resolveImport(tree, main, rootArg.text);
  const componentPath = imported?.file ?? mainPath;
  const className = imported?.name ?? rootArg.text;
  const componentText = readText(tree, componentPath) ?? '';
  const source = parse(componentPath, componentText);
  const klass = findClass(source, className);
  const metadata = klass && componentMetadata(klass);
  if (!metadata) throw new UnsupportedProjectError(`could not find the @Component of ${className}`);
  const standalone = property(metadata, 'standalone');
  if (standalone?.initializer.kind === ts.SyntaxKind.FalseKeyword) {
    throw new UnsupportedProjectError(`${className} is not a standalone component`);
  }

  const edits: TextEdit[] = [];
  const files = new Map<string, string>();
  const [importEdit, local] = importStatementEdit(source);
  const arrayEdit = importsEdit(componentText, metadata, local);
  const template = property(metadata, 'template');
  const templateUrl = property(metadata, 'templateUrl');
  let templateEdit: TextEdit | null = null;

  if (template) {
    const value = template.initializer;
    if (!ts.isStringLiteral(value) && !ts.isNoSubstitutionTemplateLiteral(value)) {
      throw new UnsupportedProjectError('the template of the root component is not a plain string');
    }
    templateEdit = inlineTemplateEdit(componentText, value);
  } else if (templateUrl && ts.isStringLiteral(templateUrl.initializer)) {
    const htmlPath = posix.join(posix.dirname(componentPath), templateUrl.initializer.text);
    const html = readText(tree, htmlPath);
    if (html === null) throw new UnsupportedProjectError(`${htmlPath} does not exist`);
    if (!html.includes(SELECTOR)) {
      files.set(htmlPath, `${html}${html.endsWith('\n') ? '' : '\n'}<${SELECTOR} />\n`);
    }
  } else {
    throw new UnsupportedProjectError('the root component has no template or templateUrl');
  }

  const needsComponentEdits = importEdit !== null || arrayEdit !== null || templateEdit !== null;
  if (needsComponentEdits) {
    for (const edit of [importEdit, arrayEdit, templateEdit]) if (edit) edits.push(edit);
    files.set(componentPath, applyEdits(componentText, edits));
  }

  return {
    providerPresent: hasProvider(tree, mainPath),
    files,
    componentPresent: files.size === 0,
  };
}
