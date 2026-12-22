#!/usr/bin/env node
/**
 * Test discovery + run for the packages that use Node's built-in test runner.
 *
 * `node --test "src/**\/*.test.ts"` looks like it should work, but it does not, for two independent
 * reasons that both bite only in CI:
 *   - Node 20 does not expand globs in `--test` arguments; it treats the pattern as a literal path
 *     and fails with "Could not find '.../src/**\/*.test.ts'".
 *   - `**` is only expanded by POSIX shells with `globstar` enabled, which is off by default in
 *     `sh`/`dash` — the shell Docker and npm-script execution actually use — and does not exist at
 *     all on Windows `cmd`.
 *
 * So discovery happens here, in Node, where it behaves identically everywhere. Exits non-zero when
 * no test files are found, so a broken glob or a moved directory fails the build instead of
 * silently "passing" with zero tests.
 *
 * Usage: node scripts/node-test.mjs <dir...>
 */
import { existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, relative, resolve } from 'node:path';

const TEST_FILE = /\.test\.(?:[cm]?tsx?|[cm]?jsx?)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.git', '.turbo']);

function collect(dir, found) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collect(join(dir, entry.name), found);
    } else if (entry.isFile() && TEST_FILE.test(entry.name)) {
      found.push(join(dir, entry.name));
    }
  }
  return found;
}

const roots = process.argv.slice(2);
if (roots.length === 0) {
  console.error('usage: node scripts/node-test.mjs <dir...>');
  process.exit(2);
}

const files = [];
for (const root of roots) {
  const absolute = resolve(process.cwd(), root);
  if (!existsSync(absolute)) {
    console.error(`node-test: test root does not exist: ${root}`);
    process.exit(2);
  }
  collect(absolute, files);
}

if (files.length === 0) {
  console.error(`node-test: no test files found under ${roots.join(', ')} (looked for *.test.ts/tsx/js)`);
  process.exit(1);
}

files.sort();
console.error(`node-test: running ${files.length} test file(s)`);
for (const file of files) console.error(`  ${relative(process.cwd(), file)}`);

// `--import tsx` is resolved against the package's own node_modules because the child inherits this
// cwd, which is the package directory pnpm runs the script from. Node 20 cannot load TypeScript on
// its own, so the loader is required rather than optional.
const run = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...files], { stdio: 'inherit' });
if (run.error) {
  console.error(run.error);
  process.exit(1);
}
process.exit(run.status ?? 1);
