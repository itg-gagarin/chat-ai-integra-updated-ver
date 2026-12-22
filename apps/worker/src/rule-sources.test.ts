import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findRuleFiles, validateRuleSources } from './rule-sources';

const RULE_DIR = resolve(import.meta.dirname, '../../../rule');

/**
 * The worker's boot gate, tested in the worker package.
 *
 * This used to live in the API's vitest suite, which reached across into `apps/worker/src` by
 * relative path. That import was not a declared dependency, and in the API container the worker
 * source is baked in at image-build time rather than mounted — so the test read a frozen copy and
 * could pass while the real worker failed. It is here now, next to the code it covers.
 *
 * It uses Node's built-in test runner rather than adding a framework: `tsx` is already a worker
 * devDependency, and the worker has no other test needs.
 */
describe('worker rule-source boot gate', () => {
  let temporary: string;

  before(async () => { temporary = await mkdtemp(join(tmpdir(), 'integra-rule-sources-')); });
  after(async () => { await rm(temporary, { recursive: true, force: true }); });

  const withDocuments = async (documents: Record<string, string>) => {
    const directory = await mkdtemp(join(temporary, 'case-'));
    for (const [name, body] of Object.entries(documents)) await writeFile(join(directory, name), body, 'utf8');
    return directory;
  };

  const rejects = async (run: () => Promise<unknown>, pattern: RegExp) => {
    await assert.rejects(run, (error: Error) => {
      assert.match(error.message, pattern);
      return true;
    });
  };

  it('accepts all six committed YAML files, product-routing.yaml included', async () => {
    const validated = await validateRuleSources({ rulesDir: RULE_DIR });
    assert.deepEqual(validated.map((source) => basename(source.file)).sort(), [
      'categories.yaml',
      'fallback.yaml',
      'pic.yaml',
      'product-routing.yaml',
      'response-policy.yaml',
      'routing.yaml',
      'sales-intake.yaml',
    ]);
    assert.ok(validated.every((source) => source.sha256.length === 64));
  });

  it('accepts product-routing.yaml specifically — the file that caused the outage', async () => {
    const validated = await validateRuleSources({ rulesDir: RULE_DIR });
    assert.ok(validated.some((source) => source.file.endsWith('product-routing.yaml')));
  });

  it('finds exactly the rule files on disk', async () => {
    const files = await findRuleFiles(RULE_DIR);
    assert.equal(files.length, 7);
    assert.ok(files.every((file) => file.endsWith('.yaml') || file.endsWith('.yml')));
  });

  it('rejects an unknown root, so a rule set this build cannot load never starts a queue', async () => {
    const directory = await withDocuments({ 'mystery.yaml': 'version: "1.0"\nmystery_policy:\n  enabled: true\n' });
    await rejects(() => validateRuleSources({ rulesDir: directory }), /Unsupported rule schema in .*mystery\.yaml/);
  });

  it('rejects an unknown root even when valid files sit beside it', async () => {
    const directory = await withDocuments({
      'routing.yaml': 'version: "2.1"\nrouting:\n  default_category: OTHERS\n',
      'rogue.yaml': 'version: "1.0"\nrogue_root: true\n',
    });
    await rejects(() => validateRuleSources({ rulesDir: directory }), /rogue\.yaml/);
  });

  for (const [label, body] of [
    ['a document with no version', 'product_routing:\n  enabled: true\n'],
    ['a document with only a version', 'version: "1.0"\n'],
    ['a bare scalar', 'just-a-string\n'],
    ['a list at the root', '- version: "1.0"\n'],
    ['an empty file', ''],
  ] as const) {
    it(`rejects ${label}`, async () => {
      const directory = await withDocuments({ 'candidate.yaml': body });
      await rejects(() => validateRuleSources({ rulesDir: directory }), /Unsupported rule schema/);
    });
  }

  it('still refuses to start when the rules directory holds nothing', async () => {
    const directory = await withDocuments({});
    await rejects(() => validateRuleSources({ rulesDir: directory }), /No YAML rules found/);
    await rejects(() => validateRuleSources({ rulesDir: join(temporary, 'nope') }), /No YAML rules found/);
  });

  it('allows an intentionally empty rule set only when RULES_REQUIRED is off', async () => {
    const directory = await withDocuments({});
    assert.deepEqual(await validateRuleSources({ rulesDir: directory, required: false }), []);
  });
});
