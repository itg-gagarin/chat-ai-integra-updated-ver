import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { MESSAGE_CATEGORIES } from '@integra/shared';
import { RuleFileLoaderService, type LoadedRuleFile } from './rule-file-loader.service';
import { RuleSourceAdapterService, type AdaptedRuleSource } from './rule-source-adapter.service';
import { RuleRegistryService } from './rule-registry.service';

const RULE_DIR = resolve(__dirname, '../../../../rule');

const fixture = (sourceFile: string, document: unknown): LoadedRuleFile => ({
  absolutePath: `/tmp/${sourceFile}`, sourceFile, sourceHash: 'a'.repeat(64),
  rawYaml: '', document, loadedAt: new Date(0).toISOString(),
});

describe('rule source v2', () => {
  let files: LoadedRuleFile[];
  let sources: AdaptedRuleSource[];
  const bySourceFile = (name: string) => sources.find((source) => source.metadata.source_file === name)!;

  beforeAll(async () => {
    files = await new RuleFileLoaderService().load(RULE_DIR);
    sources = files.map((file) => new RuleSourceAdapterService().adapt(file));
  });

  it('loads, hashes and classifies every provided YAML into the v2 kinds', () => {
    expect(files).toHaveLength(7);
    expect(files.every((file) => file.sourceHash.length === 64)).toBe(true);
    expect(sources.map((source) => [source.metadata.source_file, source.metadata.kind]).sort()).toEqual([
      ['categories.yaml', 'CATEGORY_POLICY'],
      ['fallback.yaml', 'FALLBACK_POLICY'],
      ['pic.yaml', 'PIC_REGISTRY'],
      ['product-routing.yaml', 'PRODUCT_ROUTING'],
      ['response-policy.yaml', 'RESPONSE_POLICY'],
      ['routing.yaml', 'EXECUTABLE'],
      ['sales-intake.yaml', 'SALES_INTAKE'],
    ]);
    expect(sources.flatMap((source) => source.rules)).toHaveLength(6);
  });

  describe('categories.yaml', () => {
    it('defines all six categories and keeps the harvested SALES/SUPPLIER direction test', () => {
      const policy = bySourceFile('categories.yaml').rawDocument as {
        categories: {
          direction_policy: string; purchase_policy: string;
          business_domains: string[];
          definitions: Record<string, { examples: unknown[] }>;
          discriminators: Array<{ pair: [string, string] }>;
        };
      };
      expect(Object.keys(policy.categories.definitions).sort()).toEqual([...MESSAGE_CATEGORIES].sort());
      // The raw-wood domains carry their direction in the name. Unqualified they read as "Integra
      // deals in timber", which is only half true — it buys raw wood and never sells it — and that
      // half answered a request for five cubic metres of teak as a Sales enquiry.
      expect(policy.categories.business_domains).toContain('raw_wood_material_supplied_to_integra');
      expect(policy.categories.business_domains).not.toContain('raw_wood_material');
      expect(policy.categories.direction_policy).toMatch(/SALES, never SUPPLIER/);
      expect(policy.categories.direction_policy).toMatch(/Raw wood travels one way only/);
      expect(policy.categories.purchase_policy).toMatch(/membeli permen/);
      expect(policy.categories.discriminators.map((item) => item.pair)).toContainEqual(['SALES', 'SUPPLIER']);
    });

    it('rejects a definition set that is missing a category', () => {
      const document = structuredClone(files.find((file) => file.sourceFile === 'categories.yaml')!.document) as {
        categories: { definitions: Record<string, unknown> };
      };
      delete document.categories.definitions.EXIM;
      expect(() => new RuleSourceAdapterService().adapt(fixture('categories.yaml', document)))
        .toThrow(/missing categories: EXIM/);
    });

    it('rejects a category outside the shared vocabulary', () => {
      const document = structuredClone(files.find((file) => file.sourceFile === 'categories.yaml')!.document) as {
        categories: { definitions: Record<string, unknown> };
      };
      document.categories.definitions.MARKETING = document.categories.definitions.SALES;
      expect(() => new RuleSourceAdapterService().adapt(fixture('categories.yaml', document)))
        .toThrow(/unknown categories: MARKETING/);
    });
  });

  describe('routing.yaml', () => {
    it('compiles one rule per category matched on the classified category', () => {
      const rules = bySourceFile('routing.yaml').rules;
      expect(rules.map((rule) => rule.id)).toEqual([
        'category-sales', 'category-hr', 'category-supplier', 'category-job', 'category-exim', 'category-others',
      ]);
      expect(rules.every((rule) => rule.phase === 'POST_CLASSIFICATION' && rule.stop_on_match)).toBe(true);
      expect(rules[0]!.conditions).toEqual([{ field: 'category', operator: 'equals', value: 'SALES' }]);
    });

    it('maps every category to the action matrix in REBUILD-PLAN §2.3 (revised)', () => {
      const actionsFor = (id: string) => bySourceFile('routing.yaml').rules.find((rule) => rule.id === id)!.actions.map((action) => action.type);
      // No separate contact leg and no CV gate: every replying category is reply-then-hand-off.
      for (const id of ['category-sales', 'category-hr', 'category-supplier', 'category-job', 'category-exim']) {
        expect(actionsFor(id)).toEqual(['SEND_AUTO_REPLY', 'SET_PIC']);
      }
      expect(actionsFor('category-others')).toEqual(['NO_AUTO_REPLY', 'SET_PIC']);
    });

    it('carries include_pic_contact into the SET_PIC payload', () => {
      const rules = bySourceFile('routing.yaml').rules;
      const job = rules.find((rule) => rule.id === 'category-job')!;
      expect(job.actions.find((action) => action.type === 'SET_PIC')!.payload).toEqual({ pic_category: 'JOB', include_pic_contact: true });
      const others = rules.find((rule) => rule.id === 'category-others')!;
      expect(others.actions.find((action) => action.type === 'SET_PIC')!.payload).toEqual({ pic_category: 'OTHERS', include_pic_contact: false });
    });

    const mutate = (change: (routing: Record<string, never>) => void) => {
      const document = structuredClone(files.find((file) => file.sourceFile === 'routing.yaml')!.document) as { routing: Record<string, never> };
      change(document.routing);
      return () => new RuleSourceAdapterService().adapt(fixture('routing.yaml', document));
    };

    it('refuses to let YAML give OTHERS an auto-reply', () => {
      expect(mutate((routing) => { (routing.rules as unknown as Array<{ category: string; auto_reply: boolean }>)
        .find((rule) => rule.category === 'OTHERS')!.auto_reply = true; }))
        .toThrow(/OTHERS must not auto-reply/);
    });

    it('refuses to let YAML disable forwarding for any category', () => {
      expect(mutate((routing) => { (routing.rules as unknown as Array<{ forward: { enabled: boolean } }>)[0]!.forward.enabled = false; }))
        .toThrow(/a message is never dropped/);
    });

    it('refuses to let YAML drop the PIC contact from a replying category', () => {
      for (const category of ['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM']) {
        expect(mutate((routing) => { (routing.rules as unknown as Array<{ category: string; include_pic_contact: boolean }>)
          .find((rule) => rule.category === category)!.include_pic_contact = false; }))
          .toThrow(new RegExp(`${category} must include the PIC contact in its auto-reply`));
      }
    });

    it('refuses to let YAML give OTHERS a PIC contact it can never deliver', () => {
      expect(mutate((routing) => { (routing.rules as unknown as Array<{ category: string; include_pic_contact: boolean }>)
        .find((rule) => rule.category === 'OTHERS')!.include_pic_contact = true; }))
        .toThrow(/OTHERS has no auto-reply, so it cannot include a PIC contact/);
    });

    it('forwards JOB unconditionally — FR-05 was withdrawn', () => {
      const job = bySourceFile('routing.yaml').rawDocument as { routing: { rules: Array<{ category: string; forward: Record<string, unknown> }> } };
      const rule = job.routing.rules.find((entry) => entry.category === 'JOB')!;
      expect(rule.forward).toEqual({ enabled: true, pic_category: 'JOB' });
      expect(rule.forward).not.toHaveProperty('requires_cv');
    });
  });

  describe('pic.yaml', () => {
    it('accepts several numbered PICs per category and keeps them ordered by priority', () => {
      const registry = bySourceFile('pic.yaml').rawDocument as {
        pic: { resolution: { strategy: string; broadcast: boolean }; contacts: Record<string, Array<{ name: string; wa_number: string; priority: number; active: boolean }>> };
      };
      expect(Object.keys(registry.pic.contacts).sort()).toEqual([...MESSAGE_CATEGORIES].sort());
      expect(registry.pic.resolution).toMatchObject({ strategy: 'sequential_by_priority', broadcast: false });
      expect(registry.pic.contacts.SALES).toHaveLength(2);
      expect(registry.pic.contacts.SALES!.map((entry) => entry.priority)).toEqual([10, 20]);
      expect(registry.pic.contacts.EXIM!.map((entry) => entry.active)).toEqual([true, false]);
    });

    it('keeps real numbers out of the repository', () => {
      const registry = bySourceFile('pic.yaml').rawDocument as { pic: { contacts: Record<string, Array<{ wa_number: string }>> } };
      const numbers = Object.values(registry.pic.contacts).flat().map((entry) => entry.wa_number);
      expect(numbers.every((number) => /^\+62[XY]+$/.test(number))).toBe(true);
    });

    it('rejects the same number twice in one category, matching UNIQUE (category, wa_number)', () => {
      const document = structuredClone(files.find((file) => file.sourceFile === 'pic.yaml')!.document) as {
        pic: { contacts: Record<string, Array<{ wa_number: string }>> };
      };
      document.pic.contacts.SALES![1]!.wa_number = document.pic.contacts.SALES![0]!.wa_number;
      expect(() => new RuleSourceAdapterService().adapt(fixture('pic.yaml', document)))
        .toThrow(/duplicate wa_number in category/);
    });

    it('rejects a category whose PICs are all inactive', () => {
      const document = structuredClone(files.find((file) => file.sourceFile === 'pic.yaml')!.document) as {
        pic: { contacts: Record<string, Array<{ active: boolean }>> };
      };
      for (const entry of document.pic.contacts.HR!) entry.active = false;
      expect(() => new RuleSourceAdapterService().adapt(fixture('pic.yaml', document)))
        .toThrow(/category needs at least one active PIC/);
    });
  });

  describe('response-policy.yaml', () => {
    it('carries a reply for every category in all three languages', () => {
      const policy = bySourceFile('response-policy.yaml').rawDocument as {
        response_policy: { categories: Record<string, { messages: Record<string, string> }>; must_not_promise: string[] };
      };
      expect(Object.keys(policy.response_policy.categories).sort()).toEqual([...MESSAGE_CATEGORIES].sort());
      for (const category of MESSAGE_CATEGORIES) {
        expect(Object.keys(policy.response_policy.categories[category]!.messages).sort()).toEqual(['en', 'id', 'zh']);
      }
      expect(policy.response_policy.must_not_promise).toEqual(expect.arrayContaining(['price', 'stock_availability', 'delivery_schedule', 'order_confirmation']));
    });

    it('rejects a policy that stops forbidding price promises', () => {
      const document = structuredClone(files.find((file) => file.sourceFile === 'response-policy.yaml')!.document) as {
        response_policy: { must_not_promise: string[] };
      };
      document.response_policy.must_not_promise = document.response_policy.must_not_promise.filter((item) => item !== 'price');
      expect(() => new RuleSourceAdapterService().adapt(fixture('response-policy.yaml', document)))
        .toThrow(/must_not_promise is missing price/);
    });

    it('requires the career link in the JOB reply for all three languages', () => {
      const policy = bySourceFile('response-policy.yaml').rawDocument as {
        response_policy: { categories: Record<string, { messages: Record<string, string> }> };
      };
      for (const language of ['id', 'en', 'zh']) {
        // The link itself comes from Settings; the template marks where it goes.
        expect(policy.response_policy.categories.JOB!.messages[language]).toContain('{career_link}');
      }
    });

    it('rejects a JOB reply that drops the career link', () => {
      const document = structuredClone(files.find((file) => file.sourceFile === 'response-policy.yaml')!.document) as {
        response_policy: { categories: Record<string, { messages: Record<string, string> }> };
      };
      document.response_policy.categories.JOB!.messages.en = 'Thank you, our Recruitment team will follow up.';
      expect(() => new RuleSourceAdapterService().adapt(fixture('response-policy.yaml', document)))
        .toThrow(/JOB reply must contain \{career_link\}/);
    });

    it('requires a pic_contact_line carrying both placeholders in every language', () => {
      const policy = bySourceFile('response-policy.yaml').rawDocument as {
        response_policy: { pic_contact_line: Record<string, string> };
      };
      for (const language of ['id', 'en', 'zh']) {
        expect(policy.response_policy.pic_contact_line[language]).toContain('{name}');
        expect(policy.response_policy.pic_contact_line[language]).toContain('{number}');
      }
    });

    it('rejects a pic_contact_line that lost a placeholder', () => {
      const document = structuredClone(files.find((file) => file.sourceFile === 'response-policy.yaml')!.document) as {
        response_policy: { pic_contact_line: Record<string, string> };
      };
      document.response_policy.pic_contact_line.en = 'Your contact person: {name}';
      expect(() => new RuleSourceAdapterService().adapt(fixture('response-policy.yaml', document)))
        .toThrow(/pic_contact_line needs both \{name\} and \{number\}/);
    });
  });

  describe('fallback.yaml', () => {
    it('ships others_auto_ack on and keeps every fallback branch forwarding', () => {
      const policy = bySourceFile('fallback.yaml').rawDocument as {
        fallback: {
          others_auto_ack: boolean;
          low_confidence: { category: string; forward: boolean; needs_manual_review: boolean };
          provider_unavailable: { forward: boolean };
          invalid_output: { forward: boolean };
          guarantees: { never_drop_message: boolean };
        };
      };
      // On since 2026-10-21, as every published policy has had it since the pilot.
      expect(policy.fallback.others_auto_ack).toBe(true);
      expect(policy.fallback.low_confidence).toMatchObject({ category: 'OTHERS', needs_manual_review: true, forward: true });
      expect(policy.fallback.provider_unavailable.forward).toBe(true);
      expect(policy.fallback.invalid_output.forward).toBe(true);
      expect(policy.fallback.guarantees.never_drop_message).toBe(true);
    });

    it('refuses a fallback branch that would drop the message', () => {
      const document = structuredClone(files.find((file) => file.sourceFile === 'fallback.yaml')!.document) as {
        fallback: { provider_unavailable: { forward: boolean } };
      };
      document.fallback.provider_unavailable.forward = false;
      expect(() => new RuleSourceAdapterService().adapt(fixture('fallback.yaml', document)))
        .toThrow(/provider_unavailable.forward/);
    });
  });

  it('rejects a YAML root that is not part of rule source v2', () => {
    expect(() => new RuleSourceAdapterService().adapt(fixture('legacy.yaml', { version: '1.2', router: { id: 'old' } })))
      .toThrow(/Unsupported rule schema in legacy.yaml/);
  });

  it('publishes one validated policy document per kind to runtime consumers on reload', async () => {
    const registry = new RuleRegistryService({ load: async () => files } as never, { compile: () => sources } as never);
    await registry.reload(false);
    expect(registry.getPolicy<{ categories: { id: string } }>('CATEGORY_POLICY')?.categories.id).toBe('message-category-classifier');
    expect(registry.getPolicy<{ pic: { contacts: Record<string, unknown[]> } }>('PIC_REGISTRY')?.pic.contacts.SALES).toHaveLength(2);
    expect(registry.getPolicy<{ fallback: { others_auto_ack: boolean } }>('FALLBACK_POLICY')?.fallback.others_auto_ack).toBe(true);
    expect(registry.getPolicy<{ response_policy: { limits: { max_sentences: number } } }>('RESPONSE_POLICY')?.response_policy.limits.max_sentences).toBe(3);
    // The v1 policy kinds no longer resolve; conversation-policy falls back to its defaults.
    expect(registry.getPolicy('GLOBAL_POLICY')).toBeUndefined();
    expect(registry.getPolicy('PROMPT_POLICY')).toBeUndefined();
  });
});
