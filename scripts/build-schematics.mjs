// SPDX-License-Identifier: MIT
// © 2026 rrstudio — ngx-command-palette

// Compiles the `ng add` schematic (CommonJS, run by the Angular CLI) into <outDir>/schematics and copies
// the JSON files next to it. `npm run build:lib` uses dist/ngx-command-palette, `npm run test:schematics`
// uses out-tsc (the tests run the compiled schematic, as the CLI does).
//   node scripts/build-schematics.mjs <outDir>
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const outDir = resolve(process.argv[2] ?? 'dist/ngx-command-palette', 'schematics');
const source = 'projects/ngx-command-palette/schematics';
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');

execFileSync(process.execPath, [tsc, '-p', join(source, 'tsconfig.json'), '--outDir', outDir], {
  stdio: 'inherit',
});
mkdirSync(join(outDir, 'ng-add'), { recursive: true });
cpSync(join(source, 'collection.json'), join(outDir, 'collection.json'));
cpSync(join(source, 'ng-add/schema.json'), join(outDir, 'ng-add/schema.json'));
// The published package.json says "type": "module"; the schematic is CommonJS
writeFileSync(join(outDir, 'package.json'), '{ "type": "commonjs" }\n');
console.log(`schematics built in ${outDir}`);
