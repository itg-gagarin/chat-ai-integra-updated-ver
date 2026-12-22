import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { RULE_DOCUMENT_ROOTS, SUPPORTED_RULE_ROOTS, isSupportedRuleDocument } from '@integra/shared';
import { RuleFileLoaderService, type LoadedRuleFile } from './rule-file-loader.service';
import { RuleSourceAdapterService } from './rule-source-adapter.service';

const RULE_DIR = resolve(__dirname, '../../../../rule');

/**
 * The contract between the API's rule adapter and the worker's boot gate.
 *
 * `rule/product-routing.yaml` once took the message queues down: the API learned the new root and
 * the worker's own hand-written copy of the list did not, so the worker exited before opening a
 * queue. The list now lives once, in `@integra/shared`, and this file guards the half the API owns
 * — that every document the adapter can load is a document the shared predicate accepts.
 *
 * The worker's own filesystem walk is tested in `apps/worker`, next to the code, rather than by
 * reaching across the package boundary from here.
 */
describe('rule document roots', () => {
  let files: LoadedRuleFile[];
  const adapter = new RuleSourceAdapterService();

  beforeAll(async () => { files = await new RuleFileLoaderService().load(RULE_DIR); });

  it('accepts every committed rule document, product-routing.yaml included', () => {
    expect(files).toHaveLength(7);
    for (const file of files) {
      expect(isSupportedRuleDocument(file.document), `${file.sourceFile} must be accepted`).toBe(true);
    }
    expect(files.some((file) => file.sourceFile === 'product-routing.yaml')).toBe(true);
  });

  /**
   * The anti-drift guard. If a seventh rule document is added to the adapter without adding its
   * root to the shared list, the worker would refuse to start on it — so this fails first, in the
   * API suite, rather than at the next deploy.
   */
  it('names exactly the roots the API adapter knows how to load', () => {
    for (const file of files) {
      const roots = Object.keys(file.document as Record<string, unknown>).filter((key) => key !== 'version');
      expect(roots.some((root) => SUPPORTED_RULE_ROOTS.has(root)), `${file.sourceFile} roots: ${roots.join(', ')}`).toBe(true);
      expect(() => adapter.adapt(file)).not.toThrow();
    }
  });

  describe('isSupportedRuleDocument', () => {
    it.each([...RULE_DOCUMENT_ROOTS])('accepts a versioned document rooted at %s', (root) => {
      expect(isSupportedRuleDocument({ version: '1.0', [root]: {} })).toBe(true);
    });

    it('accepts a normalized single-rule document, which is rooted at id', () => {
      expect(isSupportedRuleDocument({ version: '1.0', id: 'rule-1', conditions: [], actions: [] })).toBe(true);
    });

    it.each([
      ['an unknown root', { version: '1.0', unknown_root: {} }],
      ['a missing version', { product_routing: {} }],
      ['null', null],
      ['an array', [{ version: '1.0', routing: {} }]],
      ['a string', 'routing'],
      ['an empty object', {}],
    ])('rejects %s — the gate is fail-closed', (_label, document) => {
      expect(isSupportedRuleDocument(document)).toBe(false);
    });
  });
});
