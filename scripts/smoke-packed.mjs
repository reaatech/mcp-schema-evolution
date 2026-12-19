import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = process.env.RUNNER_TEMP ?? path.resolve(root, '..', '.work');
await mkdir(scratch, { recursive: true });
const temporary = await mkdtemp(path.join(scratch, 'mcp-schema-packed-'));
const packages = [
  '@reaatech/mcp-schema-evolution',
  '@reaatech/mcp-schema-evolution-cli',
  '@reaatech/mcp-schema-evolution-ci',
];
const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: 'utf8', ...options });

try {
  for (const name of packages) {
    run('pnpm', ['--filter', name, 'pack', '--pack-destination', temporary], {
      cwd: root,
      stdio: 'inherit',
    });
  }
  const archives = (await readdir(temporary))
    .filter((file) => file.endsWith('.tgz'))
    .map((file) => path.join(temporary, file));
  assert.equal(archives.length, packages.length);

  const consumer = path.join(temporary, 'consumer');
  await mkdir(consumer);
  await writeFile(
    path.join(consumer, 'package.json'),
    JSON.stringify({ private: true, type: 'module' }),
  );
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', ...archives], {
    cwd: consumer,
    stdio: 'inherit',
  });

  await writeFile(
    path.join(consumer, 'esm.mjs'),
    `import assert from 'node:assert/strict';
import { diffToolSnapshots } from '@reaatech/mcp-schema-evolution';
import { formatReport } from '@reaatech/mcp-schema-evolution-ci';
const result = diffToolSnapshots([], []);
assert.equal(result.ok, true);
assert.match(formatReport({ ok: true, changes: [], breakingCount: 0, acknowledged: false }), /passed/i);
console.log('esm ok');
`,
  );
  run('node', ['esm.mjs'], { cwd: consumer, stdio: 'inherit' });

  await writeFile(
    path.join(consumer, 'cjs.cjs'),
    `const assert = require('node:assert/strict');
const core = require('@reaatech/mcp-schema-evolution');
const ci = require('@reaatech/mcp-schema-evolution-ci');
assert.equal(core.diffToolSnapshots([], []).ok, true);
assert.equal(typeof ci.validateSnapshot, 'function');
console.log('cjs ok');
`,
  );
  run('node', ['cjs.cjs'], { cwd: consumer, stdio: 'inherit' });

  const cliVersion = run(path.join(consumer, 'node_modules/.bin/mcp-evolution'), ['--version']);
  assert.match(cliVersion.trim(), /^\d+\.\d+\.\d+$/);
  const ciHelp = run(path.join(consumer, 'node_modules/.bin/mcp-evolution-ci'), ['--help']);
  assert.match(ciHelp, /--base <path>/);
  console.log('CLIs ok');

  const typesFile = path.join(consumer, 'types.ts');
  await writeFile(
    typesFile,
    `import { diffToolSnapshots, type Tool } from '@reaatech/mcp-schema-evolution';
import { formatReport, type ValidationResult } from '@reaatech/mcp-schema-evolution-ci';
const tools: Tool[] = [];
const result = diffToolSnapshots(tools, tools);
const validation: ValidationResult = { ok: true, changes: [], breakingCount: 0, acknowledged: false };
void result;
void formatReport(validation);
`,
  );
  run(
    'pnpm',
    [
      'exec',
      'tsc',
      '--ignoreConfig',
      '--noEmit',
      '--strict',
      '--skipLibCheck',
      '--module',
      'nodenext',
      '--moduleResolution',
      'nodenext',
      '--target',
      'es2022',
      typesFile,
    ],
    { cwd: root, stdio: 'inherit' },
  );
  console.log('types ok');
  console.log('Packed packages verified.');
} finally {
  await rm(temporary, { recursive: true, force: true });
}
