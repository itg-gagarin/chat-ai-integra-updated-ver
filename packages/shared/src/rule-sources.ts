/**
 * What counts as a rule document, in one place.
 *
 * This exists because it was previously encoded twice: once in the API's RuleSourceAdapterService
 * and once, by hand, in the worker's startup check. Adding `rule/product-routing.yaml` updated the
 * first and not the second, so the worker refused to start and the message queues never opened —
 * an outage caused by two copies of one list. Both sides now read this one.
 *
 * Nothing here parses or validates a document's contents; that is the adapter's job, and the
 * worker deliberately does not duplicate it. This is only the question the worker needs answered
 * at boot: "is this file something this system knows how to load at all?"
 */

/** The policy documents in `rule/`, each identified by its root key. */
export const RULE_DOCUMENT_ROOTS = [
  'categories',
  'routing',
  'pic',
  'response_policy',
  'fallback',
  'product_routing',
  'sales_intake',
] as const;

export type RuleDocumentRoot = (typeof RULE_DOCUMENT_ROOTS)[number];

/**
 * A single normalized rule file is identified by `id` rather than by a policy root. The adapter
 * additionally requires `conditions` and `actions`; the boot check does not look that deep.
 */
export const NORMALIZED_RULE_ROOT = 'id';

/** Every root key that may legitimately appear at the top of a rule file. */
export const SUPPORTED_RULE_ROOTS: ReadonlySet<string> = new Set<string>([
  ...RULE_DOCUMENT_ROOTS,
  NORMALIZED_RULE_ROOT,
]);

/**
 * Fail-closed: a document is supported only when it is an object, carries a `version`, and names
 * at least one root this system recognises. Anything else — a stray YAML, a renamed root, a file
 * from a future version — is rejected, which is what stops a half-understood rule set from
 * reaching the runtime.
 */
export function isSupportedRuleDocument(document: unknown): boolean {
  if (!document || typeof document !== 'object' || Array.isArray(document)) return false;
  const keys = Object.keys(document as Record<string, unknown>);
  if (!keys.includes('version')) return false;
  return keys.some((key) => SUPPORTED_RULE_ROOTS.has(key));
}
