import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ClassifierService } from '../classifier/classifier.service';
import { PlaygroundController } from '../orchestrator/playground.controller';
import { SimResultSchema } from '../orchestrator/playground-simulation.schema';
import { RulePolicySimulatorService } from '../rules/rule-policy-simulator.service';
import type { RulePolicySnapshot } from '../rules/rule-policy.schema';
import { loadYamlSnapshot } from '../rules/testing/rule-policy.harness';

/**
 * The Playground shows which labelled examples the classifier used (2026-11-04), through the same
 * classifier and the same storedExamples the WhatsApp pipeline uses: the simulation (its own spec,
 * playground-simulation.spec.ts), the chat preview and the draft simulator here. The lookup is a
 * mock; nothing is embedded for real.
 */

const ID_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const EXAMPLE = {
  id: ID_A, text: 'kami pabrik engsel', language: 'id', category: 'SUPPLIER', others_reason: null, product_category: null, note: null, similarity: 0.91234,
};

const supplier = { category: 'SUPPLIER', language: 'id', confidence: 'high', has_cv: false, needs_manual_review: false, summary: 'Vendor.', others_reason: null, flags: [], is_complaint: false };

describe('the simulation result', () => {
  it('carries the examples, and a snapshot from before they existed still parses with none', () => {
    const base = {
      classified_at: '2026-11-04T03:00:00.000Z', category: 'SUPPLIER', confidence: 'high', language: 'id', has_cv: false, needs_manual_review: false,
      summary: 'Vendor.', routing_key: 'SUPPLIER', label_source: 'classifier', mode: 'single_shot', new_matter: false, session_state: 'handed_over',
      auto_reply: { status: 'SENT' }, forward: { status: 'SENT' }, merged: 1,
    };
    expect(SimResultSchema.parse(base).labelled_examples).toEqual([]);
    expect(SimResultSchema.parse({ ...base, labelled_examples: [{ id: ID_A, similarity: 0.912 }] }).labelled_examples).toEqual([{ id: ID_A, similarity: 0.912 }]);
    expect(SimResultSchema.safeParse({ ...base, labelled_examples: [{ id: 'not-a-uuid', similarity: 0.9 }] }).success).toBe(false);
  });
});

describe('the Playground chat preview', () => {
  it('returns the examples the orchestrator\'s classification used', async () => {
    const orchestrator = {
      process: vi.fn().mockResolvedValue({
        classification: { ...supplier, product_category: null, product_confidence: 'unknown', product_reason: '', labelled_examples: [{ id: ID_A, similarity: 0.912 }] },
        route: { pic: null, routing_key: 'SUPPLIER', product_group: null, product_fallback_reason: null, special_action: null },
        plan: { auto_reply: { send: true }, forward: { send: true } }, conversation: { mode: 'single_shot', new_matter: false }, validation: { valid: true, errors: [] },
        debug: {},
      }),
    };
    const controller = new PlaygroundController(orchestrator as never, {} as never);
    const response = await controller.chat({ message: 'kami pabrik engsel' });
    expect(response.labelled_examples).toEqual([{ id: ID_A, similarity: 0.912 }]);
  });
});

describe('the draft simulator', () => {
  let snapshot: RulePolicySnapshot;
  beforeAll(async () => { snapshot = (await loadYamlSnapshot()).snapshot; });

  it('runs the real classifier, with the same lookup, and reports the examples it was shown', async () => {
    const lookup = vi.fn().mockResolvedValue([EXAMPLE]);
    const llm = { structuredChat: vi.fn(async (_messages: unknown, parse: (value: unknown) => unknown) => ({ content: parse(supplier), model: 'claude-test', usage: {} })) };
    const classifier = new ClassifierService(llm as never, undefined, undefined, undefined, { lookup } as never);
    const result = await new RulePolicySimulatorService(classifier).simulate(snapshot, { message: 'kami pabrik engsel' });
    expect(result.mode).toBe('llm_classification');
    expect(result.classification?.labelled_examples).toEqual([{ id: ID_A, similarity: 0.912 }]);
    // The draft's own labelled_examples settings, which the YAML ships at the defaults.
    expect(lookup).toHaveBeenCalledWith('kami pabrik engsel', { enabled: true, max_examples: 5, min_similarity: 0.6 }, { excludeIds: undefined });
  });
});
