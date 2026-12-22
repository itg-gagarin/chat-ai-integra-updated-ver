import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { RuleFileLoaderService, type LoadedRuleFile } from './rule-file-loader.service';
import { RuleSourceAdapterService, RuleValidationError } from './rule-source-adapter.service';
import { EditablePolicySchema, applyEditablePatch, toEditableView } from './rule-policy.editable';
import type { RulePolicySnapshot } from './rule-policy.schema';
import { misconductReplyProblems } from '../orchestrator/misconduct-report';

const RULE_DIR = resolve(__dirname, '../../../../rule');

/**
 * Every test here edits a policy the way the dashboard would and proves the server refuses it.
 * Two defences are exercised separately, because either one alone would be a single point of
 * failure:
 *
 *   - the schema, which rejects an invalid document however it arrived (a hand-written UPDATE,
 *     a restored backup, a compromised client);
 *   - the editable whitelist, which means a request body cannot even express most of these.
 */
describe('rule policy invariants', () => {
  const adapter = new RuleSourceAdapterService();
  let baseline: RulePolicySnapshot;
  let picFile: LoadedRuleFile;

  const tampered = (mutate: (snapshot: RulePolicySnapshot) => void): RulePolicySnapshot => {
    const snapshot = structuredClone(baseline);
    mutate(snapshot);
    return snapshot;
  };

  /** Runs a tampered snapshot through the exact call publish uses, and returns its complaints. */
  const reject = (mutate: (snapshot: RulePolicySnapshot) => void): RuleValidationError => {
    try {
      adapter.adaptSnapshot(tampered(mutate), { version: 99 });
    } catch (error) {
      if (error instanceof RuleValidationError) return error;
      throw error;
    }
    throw new Error('expected the snapshot to be rejected, but it validated');
  };

  const routingRule = (snapshot: RulePolicySnapshot, category: string) =>
    snapshot.routing.routing.rules.find((rule) => rule.category === category)!;

  beforeAll(async () => {
    const files = await new RuleFileLoaderService().load(RULE_DIR);
    picFile = files.find((file) => file.sourceFile === 'pic.yaml')!;
    const documents = new Map(files.map((file) => {
      const source = adapter.adapt(file);
      return [source.metadata.kind, source.rawDocument];
    }));
    baseline = {
      categories: documents.get('CATEGORY_POLICY'),
      routing: documents.get('EXECUTABLE'),
      response_policy: documents.get('RESPONSE_POLICY'),
      fallback: documents.get('FALLBACK_POLICY'),
      product_routing: documents.get('PRODUCT_ROUTING'),
      sales_intake: documents.get('SALES_INTAKE'),
    } as RulePolicySnapshot;
  });

  it('accepts the committed YAML as a snapshot, so the baseline is genuinely publishable', () => {
    const sources = adapter.adaptSnapshot(baseline, { version: 1 });
    expect(sources.map((source) => source.metadata.kind).sort()).toEqual(['CATEGORY_POLICY', 'EXECUTABLE', 'FALLBACK_POLICY', 'PRODUCT_ROUTING', 'RESPONSE_POLICY', 'SALES_INTAKE']);
    expect(sources.flatMap((source) => source.rules)).toHaveLength(6);
  });

  it('keeps the committed category wording inside the editor limits, so a from_yaml draft can be saved', () => {
    // The editor caps each field (300 characters per include, 1200 per policy, 24 examples...).
    // A YAML line that outgrows them publishes fine but leaves the dashboard unable to save.
    const view = toEditableView(baseline);
    expect(() => EditablePolicySchema.parse({ categories: view.categories })).not.toThrow();
  });

  // --- routing -----------------------------------------------------------------------------

  it.each(['SALES', 'HR', 'OTHERS'])('refuses to stop forwarding %s', (category) => {
    const error = reject((snapshot) => { routingRule(snapshot, category).forward.enabled = false; });
    expect(error.message).toMatch(new RegExp(`${category} must forward; a message is never dropped`));
    expect(error.issues[0]!.document).toBe('routing');
  });

  it('refuses to switch off the SALES auto-reply, which is how the intake asks', () => {
    expect(reject((snapshot) => { routingRule(snapshot, 'SALES').auto_reply = false; }).message).toMatch(/SALES must auto-reply/);
  });

  it.each(['HR', 'SUPPLIER', 'JOB', 'EXIM'])('lets %s stop replying, but not hand out a contact it never sends', (category) => {
    expect(reject((snapshot) => { routingRule(snapshot, category).auto_reply = false; }).message)
      .toMatch(new RegExp(`${category} does not auto-reply, so it cannot include a PIC contact`));
    expect(() => adapter.adaptSnapshot(tampered((snapshot) => {
      Object.assign(routingRule(snapshot, category), { auto_reply: false, include_pic_contact: false });
    }), { version: 40 })).not.toThrow();
  });

  it.each(['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM'])('lets the %s reply go without the PIC contact', (category) => {
    expect(() => adapter.adaptSnapshot(tampered((snapshot) => {
      routingRule(snapshot, category).include_pic_contact = false;
    }), { version: 41 })).not.toThrow();
  });

  it.each(['SUPPLIER', 'JOB', 'EXIM'])('lets %s stay on the dashboard, but not hand out a contact who never heard of it', (category) => {
    expect(reject((snapshot) => { routingRule(snapshot, category).forward.enabled = false; }).message)
      .toMatch(new RegExp(`${category} is not forwarded, so it cannot hand out a PIC contact`));
    expect(() => adapter.adaptSnapshot(tampered((snapshot) => {
      const rule = routingRule(snapshot, category);
      rule.forward.enabled = false;
      rule.include_pic_contact = false;
    }), { version: 42 })).not.toThrow();
  });

  it('refuses to give OTHERS an auto-reply through routing', () => {
    expect(reject((snapshot) => { routingRule(snapshot, 'OTHERS').auto_reply = true; }).message)
      .toMatch(/OTHERS must not auto-reply/);
  });

  it('refuses to give OTHERS a PIC contact through routing', () => {
    expect(reject((snapshot) => { routingRule(snapshot, 'OTHERS').include_pic_contact = true; }).message)
      .toMatch(/OTHERS has no auto-reply, so it cannot include a PIC contact/);
  });

  it.each(['spam', 'greeting', 'admin'] as const)('refuses to let OTHERS/%s start replying', (reason) => {
    // Answering any of these tells a list broker the number is live and earns nothing back, so
    // they are refused by the schema rather than left to a switch.
    const error = reject((snapshot) => { snapshot.routing.routing.others_replies = { ...snapshot.routing.routing.others_replies, [reason]: true }; });
    expect(error.message).toMatch(new RegExp(`OTHERS/${reason} must stay silent`));
  });

  it('does let OTHERS/unclear be switched on, because asking for detail is not guessing', () => {
    // It was silent on the grounds that replying means guessing at someone hard to read. Saying
    // "tell us a little more" is not a guess, and the alternative was answering a real buyer with
    // nothing at all — the category is discarded whenever confidence is low, so every genuinely
    // ambiguous message lands here, including people plainly doing business who wrote too little.
    expect(() => adapter.adaptSnapshot(tampered((snapshot) => {
      snapshot.routing.routing.others_replies = { ...snapshot.routing.routing.others_replies, unclear: true };
    }), { version: 30 })).not.toThrow();
  });

  it('lets the dashboard flip the unclear switch, which is the whole point of it being a switch', () => {
    // It was promised as something an operator could turn off in seconds without a deploy. That
    // was only true once `others_replies` reached the editable whitelist, which it had not.
    const on = applyEditablePatch(baseline, EditablePolicySchema.parse({ routing: { others_replies: { unclear: true } } }));
    expect(on.routing.routing.others_replies?.unclear).toBe(true);
    expect(() => adapter.adaptSnapshot(on, { version: 31 })).not.toThrow();

    const off = applyEditablePatch(on, EditablePolicySchema.parse({ routing: { others_replies: { unclear: false } } }));
    expect(off.routing.routing.others_replies?.unclear).toBe(false);
  });

  it('still refuses a silent reason the dashboard tried to switch on', () => {
    // The whitelist only names `unclear`, so the other keys never reach the snapshot at all.
    const patch = EditablePolicySchema.parse({ routing: { others_replies: { unclear: true, spam: true } } });
    expect(patch.routing?.others_replies).toEqual({ unclear: true });

    const next = applyEditablePatch(baseline, patch);
    expect(next.routing.routing.others_replies?.spam).toBe(false);
  });

  describe('OTHERS forwarding switches (2026-10-20)', () => {
    it('ships greetings, unplaceable messages, spam and OTPs off, and the rest on', () => {
      expect(baseline.routing.routing.others_forwards).toEqual({
        out_of_scope: true, media_no_caption: true, spam: false, greeting: false, admin: false, unclear: false,
      });
    });

    it('refuses a policy that stops forwarding caption-less files', () => {
      const error = reject((snapshot) => {
        snapshot.routing.routing.others_forwards = { ...snapshot.routing.routing.others_forwards, media_no_caption: false };
      });
      expect(error.issues.some((issue) => String(issue.path).includes('others_forwards.media_no_caption'))).toBe(true);
    });

    it('lets the dashboard switch a reason, but never caption-less files', () => {
      const patch = EditablePolicySchema.parse({ routing: { others_forwards: { spam: true, media_no_caption: false } } });
      expect(patch.routing?.others_forwards).toEqual({ spam: true });
      const next = applyEditablePatch(baseline, patch);
      expect(next.routing.routing.others_forwards).toMatchObject({ spam: true, greeting: false, media_no_caption: true });
    });

    it('fills every reason in when a policy that predates the switches is edited', () => {
      const old = structuredClone(baseline);
      delete old.routing.routing.others_forwards;
      const next = applyEditablePatch(old, EditablePolicySchema.parse({ routing: { others_forwards: { unclear: true } } }));
      expect(next.routing.routing.others_forwards).toEqual({
        out_of_scope: true, media_no_caption: true, spam: false, greeting: false, admin: false, unclear: true,
      });
    });
  });

  it('ships that switch on, and the acknowledgement with it, as the published policies have them', () => {
    // Every published policy had both on since the pilot. With the rule files saying otherwise, a
    // draft taken from them switched both off and someone had to remember to switch them back
    // (2026-10-21). The switch stays a switch: the dashboard can still turn either off.
    expect(baseline.routing.routing.others_replies?.unclear).toBe(true);
    expect(baseline.fallback.fallback.others_auto_ack).toBe(true);
    expect(baseline.response_policy.response_policy.others_messages?.unclear?.id).toBeTruthy();
  });

  it('does allow the two OTHERS replies that are meant to be switchable', () => {
    expect(() => adapter.adaptSnapshot(tampered((snapshot) => {
      snapshot.routing.routing.others_replies = { ...snapshot.routing.routing.others_replies, out_of_scope: false, media_no_caption: false };
    }), { version: 99 })).not.toThrow();
  });

  it('accepts a routing document published before the OTHERS reasons existed', () => {
    // An old published policy must still load, or a rollback would take the runtime down with it.
    expect(() => adapter.adaptSnapshot(tampered((snapshot) => {
      delete (snapshot.routing.routing as { others_replies?: unknown }).others_replies;
    }), { version: 99 })).not.toThrow();
  });

  it('refuses a routing table that has lost or duplicated a category', () => {
    expect(reject((snapshot) => { snapshot.routing.routing.rules.splice(2, 1); }).message).toMatch(/Array must contain at least 6/);
    expect(reject((snapshot) => { routingRule(snapshot, 'HR').category = 'SALES'; }).message).toMatch(/duplicate categories: SALES/);
  });

  // --- fallback ----------------------------------------------------------------------------

  it.each(['low_confidence', 'provider_unavailable', 'invalid_output'] as const)('keeps the %s branch on OTHERS', (branch) => {
    expect(reject((snapshot) => { (snapshot.fallback.fallback[branch] as { category: string }).category = 'SALES'; }).message)
      .toMatch(/fallback/);
  });

  it.each(['low_confidence', 'provider_unavailable', 'invalid_output'] as const)('keeps %s flagged for manual review, silent and forwarded', (branch) => {
    expect(reject((snapshot) => { (snapshot.fallback.fallback[branch] as { needs_manual_review: boolean }).needs_manual_review = false; })).toBeInstanceOf(RuleValidationError);
    expect(reject((snapshot) => { (snapshot.fallback.fallback[branch] as { auto_reply: boolean }).auto_reply = true; })).toBeInstanceOf(RuleValidationError);
    expect(reject((snapshot) => { (snapshot.fallback.fallback[branch] as { forward: boolean }).forward = false; })).toBeInstanceOf(RuleValidationError);
  });

  it('refuses to withdraw the never-drop guarantees', () => {
    expect(reject((snapshot) => { snapshot.fallback.fallback.guarantees.always_forward = false as never; })).toBeInstanceOf(RuleValidationError);
    expect(reject((snapshot) => { snapshot.fallback.fallback.guarantees.never_drop_message = false as never; })).toBeInstanceOf(RuleValidationError);
  });

  it('does allow the one fallback field that is meant to be editable', () => {
    const sources = adapter.adaptSnapshot(tampered((snapshot) => { snapshot.fallback.fallback.others_auto_ack = true; }), { version: 2 });
    const fallback = sources.find((source) => source.metadata.kind === 'FALLBACK_POLICY')!.rawDocument as { fallback: { others_auto_ack: boolean } };
    expect(fallback.fallback.others_auto_ack).toBe(true);
  });

  // --- response policy ---------------------------------------------------------------------

  it.each(['id', 'en', 'zh'] as const)('refuses a %s PIC contact line that lost {number}', (language) => {
    const error = reject((snapshot) => {
      snapshot.response_policy.response_policy.pic_contact_line[language] = 'Hubungi {name} saja';
    });
    expect(error.message).toMatch(/pic_contact_line needs both \{name\} and \{number\}/);
  });

  it.each(['id', 'en', 'zh'] as const)('refuses a %s PIC contact line that lost {name}', (language) => {
    expect(reject((snapshot) => {
      snapshot.response_policy.response_policy.pic_contact_line[language] = 'Nomor: {number}';
    }).message).toMatch(/pic_contact_line needs both \{name\} and \{number\}/);
  });

  it.each(['id', 'en', 'zh'] as const)('refuses a %s JOB reply that dropped the career link', (language) => {
    const error = reject((snapshot) => {
      snapshot.response_policy.response_policy.categories.JOB!.messages[language] = 'Terima kasih, lamaran Anda kami terima.';
    });
    expect(error.message).toMatch(/JOB reply must contain \{career_link\}/);
  });

  it('still accepts a JOB reply that spells the old link out, as policies published before Settings did', () => {
    // v26 and earlier carry the literal link; refusing them would drop a live policy back to YAML.
    expect(() => adapter.adaptSnapshot(tampered((snapshot) => {
      snapshot.response_policy.response_policy.categories.JOB!.messages.id = 'Lowongan ada di https://career.integragroup-indonesia.com/career';
    }), { version: 40 })).not.toThrow();
  });

  it.each(['price', 'stock_availability', 'delivery_schedule', 'order_confirmation'])('refuses to remove %s from must_not_promise', (promise) => {
    const error = reject((snapshot) => {
      const policy = snapshot.response_policy.response_policy;
      policy.must_not_promise = policy.must_not_promise.filter((item) => item !== promise);
    });
    expect(error.message).toMatch(new RegExp(`must_not_promise is missing ${promise}`));
  });

  it('refuses a response policy that lost a category', () => {
    expect(reject((snapshot) => { delete snapshot.response_policy.response_policy.categories.EXIM; }).message)
      .toMatch(/missing categories: EXIM/);
  });

  // --- categories --------------------------------------------------------------------------

  it('refuses category definitions that lost a category or invented one', () => {
    expect(reject((snapshot) => { delete snapshot.categories.categories.definitions.JOB; }).message).toMatch(/missing categories: JOB/);
    expect(reject((snapshot) => {
      snapshot.categories.categories.definitions.MARKETING = snapshot.categories.categories.definitions.SALES!;
    }).message).toMatch(/unknown categories: MARKETING/);
  });

  it('refuses to let the classifier start writing customer replies', () => {
    expect(reject((snapshot) => { snapshot.categories.categories.responsibility.generate_customer_reply = true as never; }))
      .toBeInstanceOf(RuleValidationError);
    expect(reject((snapshot) => { snapshot.categories.categories.responsibility.classify_only = false as never; }))
      .toBeInstanceOf(RuleValidationError);
  });

  it('refuses an empty category summary rather than shipping a blank prompt section', () => {
    expect(reject((snapshot) => { snapshot.categories.categories.definitions.SALES!.summary = ''; }))
      .toBeInstanceOf(RuleValidationError);
  });

  // --- snapshot completeness ---------------------------------------------------------------

  it('accepts a version published before the intake document existed', () => {
    // Rollback has to keep working: such a version runs on the committed sales-intake.yaml, which
    // is what every version did before the document joined the snapshot.
    expect(() => adapter.adaptSnapshot(tampered((snapshot) => {
      delete (snapshot as { sales_intake?: unknown }).sales_intake;
    }), { version: 99 })).not.toThrow();
  });

  it('still validates the intake document when a version does carry one', () => {
    const error = reject((snapshot) => { snapshot.sales_intake!.sales_intake.limits.max_ask_turns = 9; });
    expect(error.issues[0]!.document).toBe('sales_intake');
  });

  it('refuses an intake checklist that lost the fields a summary is worthless without', () => {
    const error = reject((snapshot) => {
      snapshot.sales_intake!.sales_intake.fields = snapshot.sales_intake!.sales_intake.fields.filter((field) => field.key !== 'items');
    });
    expect(error.message).toMatch(/must keep the items field/);
  });

  it('refuses a snapshot that is missing one of the four documents', () => {
    const error = reject((snapshot) => { delete (snapshot as Partial<RulePolicySnapshot>).response_policy; });
    expect(error.issues).toContainEqual({ document: 'response_policy', path: '', message: 'document is missing from the policy snapshot' });
  });

  it('reports every offending document at once rather than stopping at the first', () => {
    const error = reject((snapshot) => {
      routingRule(snapshot, 'SALES').forward.enabled = false;
      snapshot.response_policy.response_policy.pic_contact_line.id = 'no placeholders here';
    });
    expect(new Set(error.issues.map((issue) => issue.document))).toEqual(new Set(['routing', 'response_policy']));
  });

  // --- product routing ----------------------------------------------------------------------

  describe('product routing', () => {
    const productPolicy = (snapshot: RulePolicySnapshot) => snapshot.product_routing.product_routing;
    const group = (snapshot: RulePolicySnapshot, code: string) => productPolicy(snapshot).groups.find((entry) => entry.code === code)!;

    it('refuses to point product routing at any category but SALES', () => {
      expect(reject((snapshot) => { productPolicy(snapshot).applies_to_category = 'HR' as never; }))
        .toBeInstanceOf(RuleValidationError);
    });

    it('refuses to move the general fallback away from the Sales desk', () => {
      expect(reject((snapshot) => { productPolicy(snapshot).default_routing_key = 'HR' as never; }))
        .toBeInstanceOf(RuleValidationError);
      expect(reject((snapshot) => { productPolicy(snapshot).default_routing_key = 'SALES_DOORS' as never; }))
        .toBeInstanceOf(RuleValidationError);
    });

    it.each(['HR_DOORS', 'DOORS', 'SALES', 'sales_doors', 'EXIM_FREIGHT'])('refuses %s as a product target', (routingKey) => {
      const error = reject((snapshot) => { group(snapshot, 'DOORS').routing_key = routingKey; });
      expect(error.issues[0]!.document).toBe('product_routing');
    });

    it('refuses to trust a low-confidence product guess', () => {
      expect(reject((snapshot) => { productPolicy(snapshot).minimum_confidence = 'low' as never; }))
        .toBeInstanceOf(RuleValidationError);
      expect(reject((snapshot) => { productPolicy(snapshot).minimum_confidence = 'unknown' as never; }))
        .toBeInstanceOf(RuleValidationError);
    });

    it('refuses two groups sharing one code', () => {
      expect(reject((snapshot) => {
        productPolicy(snapshot).groups.push({ ...group(snapshot, 'DOORS'), routing_key: 'SALES_MILLWORK' });
      }).message).toMatch(/duplicate product group code: DOORS/);
    });

    it('refuses a group that targets the general fallback directly', () => {
      expect(reject((snapshot) => { group(snapshot, 'DOORS').routing_key = 'SALES'; }).message)
        .toMatch(/may not target the general fallback key SALES/);
    });

    it('refuses an active group the classifier could never recognise', () => {
      const error = reject((snapshot) => {
        const doors = group(snapshot, 'DOORS');
        doors.examples = [];
        doors.retrieval_terms = [];
      });
      expect(error.message).toMatch(/DOORS is active but gives the classifier nothing to recognise it by/);
    });

    it('allows an archived group to be empty, since nothing will match it anyway', () => {
      const snapshot = tampered((current) => {
        const doors = group(current, 'DOORS');
        doors.active = false;
        doors.examples = [];
        doors.retrieval_terms = [];
      });
      expect(() => adapter.adaptSnapshot(snapshot, { version: 20 })).not.toThrow();
    });

    it('refuses a malformed product group code', () => {
      expect(reject((snapshot) => { group(snapshot, 'DOORS').code = 'doors'; })).toBeInstanceOf(RuleValidationError);
      expect(reject((snapshot) => { group(snapshot, 'DOORS').code = 'DOORS-NEW'; })).toBeInstanceOf(RuleValidationError);
    });

    it('does allow the edits that are meant to be possible', () => {
      const snapshot = tampered((current) => {
        const policy = productPolicy(current);
        policy.minimum_confidence = 'high';
        policy.enabled = false;
        const doors = group(current, 'DOORS');
        doors.label = 'Pintu & Kusen';
        doors.description = 'Daun pintu, kusen, dan pintu tahan api.';
        doors.examples = ['Butuh 50 pintu hotel'];
        doors.retrieval_terms = ['pintu', 'kusen'];
        doors.active = false;
        policy.groups.push({
          code: 'GARDEN_DECKING', label: 'Decking Taman', description: 'Decking kayu luar ruang.',
          examples: ['Decking ulin untuk kolam renang'], retrieval_terms: ['decking', 'ulin'],
          routing_key: 'SALES_GARDEN_DECKING', active: true,
        });
      });
      const sources = adapter.adaptSnapshot(snapshot, { version: 21 });
      const document = sources.find((source) => source.metadata.kind === 'PRODUCT_ROUTING')!.rawDocument as RulePolicySnapshot['product_routing'];
      expect(document.product_routing.minimum_confidence).toBe('high');
      expect(document.product_routing.groups.find((entry) => entry.code === 'GARDEN_DECKING')?.routing_key).toBe('SALES_GARDEN_DECKING');
    });

    /**
     * These are not schema invariants — a keyword is content, and content is meant to be edited.
     * They guard the shipped vocabulary against the collisions that were actually observed in
     * production, where one word meant two different things to two desks.
     */
    describe('the shipped keywords, against the collisions they caused', () => {
      const activeGroups = () => productPolicy(baseline).groups.filter((entry) => entry.active);
      const termsOf = (code: string) => productPolicy(baseline).groups.find((entry) => entry.code === code)!
        .retrieval_terms.map((term) => term.toLowerCase());

      it.each([
        // "2 x 40HC" states an order volume, not a request for vehicle flooring.
        ['container', 'TRUCK_TRAILER_FLOORING'],
        ['kontainer', 'TRUCK_TRAILER_FLOORING'],
        // "lantai" is a floor of any kind; only the compounds say which desk.
        ['lantai', 'INTERIOR_FLOORING'],
        // A wall panel is millwork; a panel product is plywood.
        ['panel', 'PLYWOOD_LVL'],
        // "custom" describes half of all furniture enquiries.
        ['custom', 'MILLWORK'],
        // "pengadaan" is any government tender, school or not.
        ['pengadaan', 'SCHOOL_FURNITURE'],
      ])('does not use %s on its own as a %s keyword', (term, code) => {
        expect(termsOf(code)).not.toContain(term);
      });

      it('keeps the compound keywords that do say which desk is meant', () => {
        expect(termsOf('TRUCK_TRAILER_FLOORING')).toContain('lantai kontainer');
        expect(termsOf('INTERIOR_FLOORING')).toContain('lantai kayu');
        expect(termsOf('SCHOOL_FURNITURE')).toContain('pengadaan sekolah');
      });

      it('gives no keyword to two active desks at once', () => {
        const owners = new Map<string, string>();
        const collisions: string[] = [];
        for (const entry of activeGroups()) {
          for (const term of entry.retrieval_terms.map((value) => value.toLowerCase())) {
            if (owners.has(term)) collisions.push(`${term}: ${owners.get(term)} and ${entry.code}`);
            owners.set(term, entry.code);
          }
        }
        expect(collisions).toEqual([]);
      });
    });

    it('has no way to express an action, a condition, or a forwarding switch', () => {
      const snapshot = tampered((current) => {
        Object.assign(group(current, 'DOORS'), { actions: [{ type: 'SKIP' }], forward: false, auto_reply: false, conditions: [] });
      });
      const sources = adapter.adaptSnapshot(snapshot, { version: 22 });
      const stored = (sources.find((source) => source.metadata.kind === 'PRODUCT_ROUTING')!.rawDocument as RulePolicySnapshot['product_routing'])
        .product_routing.groups.find((entry) => entry.code === 'DOORS')!;
      // The extra keys are simply not part of the schema, so they never reach the runtime.
      expect(Object.keys(stored).sort()).toEqual(['active', 'code', 'description', 'examples', 'label', 'retrieval_terms', 'routing_key']);
    });
  });

  describe('product routing whitelist', () => {
    it('cannot reach the locked spine of product routing', () => {
      const patch = EditablePolicySchema.parse({
        product_routing: {
          enabled: false,
          applies_to_category: 'HR',
          default_routing_key: 'HR',
          minimum_confidence: 'medium',
        },
      });
      expect(Object.keys(patch.product_routing ?? {}).sort()).toEqual(['enabled', 'minimum_confidence']);

      const next = applyEditablePatch(baseline, patch);
      expect(next.product_routing.product_routing.applies_to_category).toBe('SALES');
      expect(next.product_routing.product_routing.default_routing_key).toBe('SALES');
      expect(() => adapter.adaptSnapshot(next, { version: 23 })).not.toThrow();
    });

    it('refuses a low confidence floor and a non-SALES target at the request boundary', () => {
      expect(() => EditablePolicySchema.parse({ product_routing: { minimum_confidence: 'low' } })).toThrow();
      expect(() => EditablePolicySchema.parse({
        product_routing: { groups: [{ code: 'X_RAY', label: 'X', description: 'd', routing_key: 'HR_XRAY' }] },
      })).toThrow();
    });

    it('archives a group the form stopped sending rather than deleting it', () => {
      const remaining = baseline.product_routing.product_routing.groups
        .filter((group) => group.code !== 'DOORS')
        .map((group) => ({ ...group }));
      const next = applyEditablePatch(baseline, EditablePolicySchema.parse({ product_routing: { groups: remaining } }));

      const doors = next.product_routing.product_routing.groups.find((group) => group.code === 'DOORS');
      expect(doors).toBeDefined();
      expect(doors!.active).toBe(false);
      // Its code survives, so a message classified into it a moment ago still resolves.
      expect(next.product_routing.product_routing.groups).toHaveLength(baseline.product_routing.product_routing.groups.length);
      expect(() => adapter.adaptSnapshot(next, { version: 24 })).not.toThrow();
    });

    it('keeps a code immutable: editing a group edits the row that already owns the code', () => {
      const groups = baseline.product_routing.product_routing.groups.map((group) =>
        (group.code === 'DOORS' ? { ...group, label: 'Pintu Baru' } : { ...group }));
      const next = applyEditablePatch(baseline, EditablePolicySchema.parse({ product_routing: { groups } }));
      const doors = next.product_routing.product_routing.groups.filter((group) => group.code === 'DOORS');
      expect(doors).toHaveLength(1);
      expect(doors[0]!.label).toBe('Pintu Baru');
    });

    it('adds a genuinely new group', () => {
      const groups = [
        ...baseline.product_routing.product_routing.groups.map((group) => ({ ...group })),
        { code: 'RATTAN_LAMPS', label: 'Lampu Rotan', description: 'Lampu gantung dan dekorasi rotan.', examples: [], retrieval_terms: ['lampu rotan'], routing_key: 'SALES_RATTAN_LAMPS', active: true },
      ];
      const next = applyEditablePatch(baseline, EditablePolicySchema.parse({ product_routing: { groups } }));
      expect(next.product_routing.product_routing.groups.map((group) => group.code)).toContain('RATTAN_LAMPS');
      expect(() => adapter.adaptSnapshot(next, { version: 25 })).not.toThrow();
    });

    it('projects product routing into the form view, fallback key included and read-only', () => {
      const view = toEditableView(baseline);
      expect(Object.keys(view.product_routing).sort()).toEqual(['default_routing_key', 'enabled', 'groups', 'minimum_confidence']);
      expect(view.product_routing.default_routing_key).toBe('SALES');
      expect(view.product_routing.groups).toHaveLength(11);
    });
  });

  // --- PIC stays sequential, and stays out of the snapshot ----------------------------------

  it('keeps PIC resolution sequential: a broadcast registry is refused', () => {
    const document = structuredClone(picFile.document) as { pic: { resolution: { broadcast: boolean } } };
    document.pic.resolution.broadcast = true;
    expect(() => adapter.adapt({ ...picFile, document })).toThrow(/broadcast/);
  });

  it('leaves PIC contacts out of a published snapshot entirely', () => {
    expect(Object.keys(baseline)).toEqual(['categories', 'routing', 'response_policy', 'fallback', 'product_routing', 'sales_intake']);
    const withPic = { ...baseline, pic: picFile.document } as RulePolicySnapshot;
    // An extra key is simply not read: the four documents are compiled and `pic` is ignored.
    expect(adapter.adaptSnapshot(withPic, { version: 3 }).map((source) => source.metadata.kind))
      .not.toContain('PIC_REGISTRY');
  });

  // --- the editable whitelist --------------------------------------------------------------

  describe('editable whitelist', () => {
    it('drops routing fields that are not the PIC category, even when the body names them', () => {
      const patch = EditablePolicySchema.parse({
        routing: {
          pic_category: { SALES: 'EXIM' },
          rules: [{ id: 'category-sales', category: 'SALES', auto_reply: false, include_pic_contact: false, forward: { enabled: false, pic_category: 'OTHERS' } }],
          default_category: 'SALES',
        },
      });
      expect(patch.routing).toEqual({ pic_category: { SALES: 'EXIM' } });

      const next = applyEditablePatch(baseline, patch);
      const sales = next.routing.routing.rules.find((rule) => rule.category === 'SALES')!;
      expect(sales.forward.pic_category).toBe('EXIM');
      // Everything the body tried to reach is untouched, so the result still validates.
      expect(sales.auto_reply).toBe(true);
      expect(sales.include_pic_contact).toBe(true);
      expect(sales.forward.enabled).toBe(true);
      expect(() => adapter.adaptSnapshot(next, { version: 4 })).not.toThrow();
    });

    it('cannot reach the reply language, the fallback branches, or the guarantees', () => {
      const patch = EditablePolicySchema.parse({
        response_policy: { reply_language: { fallback: 'en' } },
        fallback: {
          others_auto_ack: true,
          low_confidence: { category: 'SALES', auto_reply: true, forward: false, needs_manual_review: false },
          guarantees: { never_drop_message: false, always_forward: false, always_record_categorization: false },
        },
      });
      expect(patch.response_policy).toEqual({});
      expect(patch.fallback).toEqual({ others_auto_ack: true });

      const next = applyEditablePatch(baseline, patch);
      expect(next.response_policy.response_policy.reply_language.fallback)
        .toBe(baseline.response_policy.response_policy.reply_language.fallback);
      expect(next.fallback.fallback.low_confidence.category).toBe('OTHERS');
      expect(next.fallback.fallback.guarantees.always_forward).toBe(true);
      expect(next.fallback.fallback.others_auto_ack).toBe(true);
      expect(() => adapter.adaptSnapshot(next, { version: 5 })).not.toThrow();
    });

    it('lets the three prompt lists be extended, but not stripped of a core promise', () => {
      // The lists reach the model verbatim, so adding a ban is exactly the sort of change that
      // should not need a release. Taking the core four away is the thing publish must refuse.
      const core = baseline.response_policy.response_policy.must_not_promise;
      const next = applyEditablePatch(baseline, EditablePolicySchema.parse({
        response_policy: {
          must_not_promise: [...core, 'payment_terms'],
          must_not_contain: ['a competitor name'],
          must_convey: ['the message has been received'],
        },
      }));
      const response = next.response_policy.response_policy;
      expect(response.must_not_promise).toEqual([...core, 'payment_terms']);
      expect(response.must_not_contain).toEqual(['a competitor name']);
      expect(response.must_convey).toEqual(['the message has been received']);
      expect(() => adapter.adaptSnapshot(next, { version: 26 })).not.toThrow();

      // Dropping one of the four gets through the whitelist and dies at validation, which is where
      // the guarantee lives — the form is allowed to try, publish is not allowed to accept.
      const stripped = applyEditablePatch(baseline, EditablePolicySchema.parse({
        response_policy: { must_not_promise: core.filter((item) => item !== 'price') },
      }));
      expect(() => adapter.adaptSnapshot(stripped, { version: 27 })).toThrow(RuleValidationError);

      // An empty list never even reaches the snapshot.
      expect(() => EditablePolicySchema.parse({ response_policy: { must_not_promise: [] } })).toThrow();
      expect(() => EditablePolicySchema.parse({ response_policy: { must_convey: [] } })).toThrow();
    });

    it('cannot reach the classifier responsibility flags or the output vocabulary', () => {
      const patch = EditablePolicySchema.parse({
        categories: {
          summary: 'ignored',
          responsibility: { classify_only: false, generate_customer_reply: true },
          output: { category: ['SALES'] },
          definitions: { SALES: { summary: 'Pembeli yang menghubungi Integra.', includes: ['Tanya harga'], excludes: [], examples: [{ text: 'Halo', language: 'id', why: 'contoh' }] } },
        },
      });
      expect(Object.keys(patch.categories ?? {})).toEqual(['definitions']);

      const next = applyEditablePatch(baseline, patch);
      expect(next.categories.categories.responsibility).toEqual({ classify_only: true, generate_customer_reply: false });
      expect(next.categories.categories.definitions.SALES!.summary).toBe('Pembeli yang menghubungi Integra.');
      expect(() => adapter.adaptSnapshot(next, { version: 6 })).not.toThrow();
    });

    it('still lets a legitimate wording edit through, and it survives validation', () => {
      const patch = EditablePolicySchema.parse({
        response_policy: {
          limits: { max_sentences: 2, max_characters: 300, emoji: true },
          categories: { SALES: { tone: 'Hangat dan singkat.', messages: { id: 'Terima kasih, pesan Anda kami terima.' } } },
        },
        fallback: { others_auto_ack: true },
      });
      const next = applyEditablePatch(baseline, patch);
      const response = next.response_policy.response_policy;
      expect(response.limits).toEqual({ max_sentences: 2, max_characters: 300, emoji: true });
      expect(response.categories.SALES!.messages.id).toBe('Terima kasih, pesan Anda kami terima.');
      // The languages the editor did not touch keep their approved wording.
      expect(response.categories.SALES!.messages.en).toBe(baseline.response_policy.response_policy.categories.SALES!.messages.en);
      expect(() => adapter.adaptSnapshot(next, { version: 7 })).not.toThrow();
    });

    it('projects a snapshot to exactly the fields the form owns', () => {
      const view = toEditableView(baseline);
      expect(Object.keys(view)).toEqual(['categories', 'routing', 'response_policy', 'fallback', 'sales_intake', 'product_routing']);
      expect(Object.keys(view.routing)).toEqual(['pic_category', 'behaviour', 'others_replies', 'salutation_reply', 'others_forwards']);
      // Every reason is shown with its effective value, the shipped defaults filling any gap.
      expect(view.routing.others_forwards).toEqual({
        out_of_scope: true, spam: false, greeting: false, media_no_caption: true, admin: false, unclear: false,
      });
      // Only the one switch. The other five reasons are the stored schema's business, and three of
      // them it refuses outright.
      expect(Object.keys(view.routing.others_replies)).toEqual(['unclear']);
      expect(Object.keys(view.fallback)).toEqual(['others_auto_ack']);
      expect(Object.keys(view.response_policy)).toEqual([
        'limits', 'pic_contact_line', 'must_not_promise', 'must_not_contain', 'must_convey',
        'complaint_tone', 'others_messages', 'misconduct_report', 'categories',
      ]);
      // Which OTHERS reasons may be answered is not in the form; only the wording of the two that are.
      expect(Object.keys(view.response_policy.others_messages)).toEqual(['out_of_scope', 'media_no_caption', 'unclear', 'unclear_handover', 'salutation']);
      expect(view.routing.pic_category).toEqual({ SALES: 'SALES', HR: 'HR', SUPPLIER: 'SUPPLIER', JOB: 'JOB', EXIM: 'EXIM', OTHERS: 'OTHERS' });
    });

    it('refuses a team that is not a category of the policy', () => {
      expect(() => EditablePolicySchema.parse({ routing: { pic_category: { SALES: 'not a code' } } })).toThrow();
      const next = applyEditablePatch(baseline, EditablePolicySchema.parse({ routing: { pic_category: { SALES: 'MARKETING' } } }));
      expect(() => adapter.adaptSnapshot(next, { version: 43 })).toThrow(/SALES is sent to an unknown team: MARKETING/);
      // A team for a category the policy lacks has no rule to land on.
      expect(applyEditablePatch(baseline, EditablePolicySchema.parse({ routing: { pic_category: { MARKETING: 'SALES' } } }))).toEqual(baseline);
    });

    it('lets the classifier vocabulary be edited, but not the list of reasons itself', () => {
      // The descriptions reach the prompt, so a business change should not need a developer. The
      // reasons and labels themselves stay in code, because the router only knows those six.
      const patch = EditablePolicySchema.parse({
        categories: {
          others_reasons: { spam: 'Penawaran massal dan broadcast.' },
          flags: { human_requested: 'Pengirim minta bicara dengan staf.' },
          complaint_policy: 'Pengirim kecewa atas barang atau tagihan.',
        },
      });
      const next = applyEditablePatch(baseline, patch);
      const categories = next.categories.categories;
      expect(categories.others_reasons!.spam).toBe('Penawaran massal dan broadcast.');
      // Untouched entries keep the wording they had.
      expect(categories.others_reasons!.out_of_scope).toBe(baseline.categories.categories.others_reasons!.out_of_scope);
      expect(categories.flags!.human_requested).toBe('Pengirim minta bicara dengan staf.');
      expect(categories.complaint_policy).toBe('Pengirim kecewa atas barang atau tagihan.');
      expect(() => adapter.adaptSnapshot(next, { version: 11 })).not.toThrow();
    });

    it('lets the intake questions and pacing be edited', () => {
      const patch = EditablePolicySchema.parse({
        sales_intake: {
          limits: { max_ask_turns: 2, idle_handover_hours: 3 },
          fields: [{ key: 'items', label: 'Produk', questions: { id: 'Produk apa yang Anda cari?' } }],
          messages: { opening: { id: 'Halo, boleh kami tanya sebentar.' } },
        },
      });
      const next = applyEditablePatch(baseline, patch);
      const intake = next.sales_intake!.sales_intake;

      expect(intake.limits.max_ask_turns).toBe(2);
      expect(intake.limits.idle_handover_hours).toBe(3);
      expect(intake.fields.find((field) => field.key === 'items')!.questions.id).toBe('Produk apa yang Anda cari?');
      // The languages and fields nobody touched keep their approved wording.
      expect(intake.fields.find((field) => field.key === 'items')!.questions.en)
        .toBe(baseline.sales_intake!.sales_intake.fields.find((field) => field.key === 'items')!.questions.en);
      expect(intake.fields).toHaveLength(baseline.sales_intake!.sales_intake.fields.length);
      expect(() => adapter.adaptSnapshot(next, { version: 12 })).not.toThrow();
    });

    it('cannot invent a checklist entry the extraction prompt knows nothing about', () => {
      const next = applyEditablePatch(baseline, EditablePolicySchema.parse({
        sales_intake: { fields: [{ key: 'budget', label: 'Anggaran', questions: { id: 'Berapa anggaran Anda?' } }] },
      }));
      expect(next.sales_intake!.sales_intake.fields.some((field) => field.key === 'budget')).toBe(false);
    });

    it('refuses to push the asking limit past what the schema allows', () => {
      // Six is the ceiling since 2026-10-16; seven is one question too many.
      expect(() => EditablePolicySchema.parse({ sales_intake: { limits: { max_ask_turns: 6 } } })).not.toThrow();
      expect(() => EditablePolicySchema.parse({ sales_intake: { limits: { max_ask_turns: 7 } } })).toThrow();
      expect(() => EditablePolicySchema.parse({ sales_intake: { limits: { max_intake_hours: 200 } } })).toThrow();
    });

    it('refuses a reason or label that does not exist', () => {
      expect(() => EditablePolicySchema.parse({ categories: { others_reasons: { budget_question: 'x' } } })).toThrow();
      expect(() => EditablePolicySchema.parse({ categories: { flags: { vip_customer: 'x' } } })).toThrow();
    });

    it('lets the decline wording be edited without touching which reasons are answered', () => {
      const patch = EditablePolicySchema.parse({
        response_policy: { others_messages: { out_of_scope: { id: 'Mohon maaf, kami hanya memproduksi furnitur kayu.' } } },
      });
      const next = applyEditablePatch(baseline, patch);
      const response = next.response_policy.response_policy;
      expect(response.others_messages!.out_of_scope!.id).toBe('Mohon maaf, kami hanya memproduksi furnitur kayu.');
      // The untouched languages keep their approved wording rather than being blanked.
      expect(response.others_messages!.out_of_scope!.en).toBe(baseline.response_policy.response_policy.others_messages!.out_of_scope!.en);
      expect(response.others_messages!.media_no_caption!.id).toBe(baseline.response_policy.response_policy.others_messages!.media_no_caption!.id);
      // And the reason list itself is out of the form's reach.
      expect((patch.response_policy as Record<string, unknown>).others_replies).toBeUndefined();
      expect(() => adapter.adaptSnapshot(next, { version: 8 })).not.toThrow();
    });

    describe('the misconduct report reply (2026-12-11)', () => {
      it('ships the approved fallback in three languages, with no contact in it', () => {
        const messages = baseline.response_policy.response_policy.misconduct_report!;
        for (const language of ['id', 'en', 'zh'] as const) expect(messages[language]).toBeTruthy();
        // The user's own wording (2026-12-11), as written.
        expect(messages.id).toBe('Terima kasih sudah mempercayakan laporan ini kepada kami. Laporan Anda sudah kami terima dan akan ditangani, dan tim terkait akan menghubungi Anda untuk informasi lebih lanjut.');
        // It asks the sender for nothing, the team contacts them, and it passes the same checks a
        // generated reply must.
        for (const language of ['id', 'en', 'zh'] as const) {
          expect(misconductReplyProblems(messages[language], { language, senderMessage: '', picNames: [] })).toEqual([]);
        }
        expect(messages.id).not.toMatch(/berkenan|menambahkan|bukti/);
        expect(JSON.stringify(messages)).not.toMatch(/\d{6,}|@|\{name\}|\{number\}/);
      });

      it('is editable from the dashboard, one language at a time', () => {
        const view = toEditableView(baseline);
        expect(view.response_policy.misconduct_report.en).toBe(baseline.response_policy.response_policy.misconduct_report!.en);
        const next = applyEditablePatch(baseline, EditablePolicySchema.parse({
          response_policy: { misconduct_report: { id: 'Terima kasih atas laporan Anda. Laporan ini akan ditangani secara rahasia.' } },
        }));
        const messages = next.response_policy.response_policy.misconduct_report!;
        expect(messages.id).toBe('Terima kasih atas laporan Anda. Laporan ini akan ditangani secara rahasia.');
        expect(messages.zh).toBe(baseline.response_policy.response_policy.misconduct_report!.zh);
        expect(() => adapter.adaptSnapshot(next, { version: 9 })).not.toThrow();
      });

      it('accepts a policy published before it existed, and refuses one with a phone number or an email in it', () => {
        expect(() => adapter.adaptSnapshot(tampered((snapshot) => { delete snapshot.response_policy.response_policy.misconduct_report; }), { version: 99 })).not.toThrow();
        reject((snapshot) => { snapshot.response_policy.response_policy.misconduct_report!.id = 'Silakan hubungi 0812 3456 7890.'; });
        reject((snapshot) => { snapshot.response_policy.response_policy.misconduct_report!.en = 'Write to hr@integra.co.id.'; });
      });
    });

    describe('the unclear follow-up (2026-10-30)', () => {
      it('ships max_asks 2 and reply_mode llm, and the variants as lists', () => {
        expect(baseline.routing.routing.unclear_follow_up).toEqual({ max_asks: 2, reply_mode: 'llm' });
        const messages = baseline.response_policy.response_policy.others_messages!;
        for (const language of ['id', 'en', 'zh'] as const) {
          expect(Array.isArray(messages.unclear![language]) && messages.unclear![language].length).toBeGreaterThanOrEqual(3);
          expect(Array.isArray(messages.unclear_handover![language]) && messages.unclear_handover![language].length).toBeGreaterThanOrEqual(3);
        }
      });

      it('accepts a policy without the block, with half of it, and with the old single unclear string', () => {
        expect(() => adapter.adaptSnapshot(tampered((snapshot) => { delete snapshot.routing.routing.unclear_follow_up; }), { version: 99 })).not.toThrow();
        expect(() => adapter.adaptSnapshot(tampered((snapshot) => { snapshot.routing.routing.unclear_follow_up = { max_asks: 3 }; }), { version: 99 })).not.toThrow();
        expect(() => adapter.adaptSnapshot(tampered((snapshot) => {
          const messages = snapshot.response_policy.response_policy.others_messages!;
          messages.unclear = { id: 'Boleh dijelaskan kebutuhan Anda?', en: 'What do you need?', zh: '请问您需要什么？' };
          delete messages.unclear_handover;
        }), { version: 99 })).not.toThrow();
      });

      it.each([0, 6, 2.5])('refuses max_asks %s', (maxAsks) => {
        const error = reject((snapshot) => { snapshot.routing.routing.unclear_follow_up = { max_asks: maxAsks, reply_mode: 'llm' }; });
        expect(error.issues.some((issue) => issue.path.includes('max_asks'))).toBe(true);
      });

      it('refuses a reply mode that does not exist, and an empty variant list', () => {
        reject((snapshot) => { snapshot.routing.routing.unclear_follow_up = { reply_mode: 'freestyle' as 'llm' }; });
        reject((snapshot) => { snapshot.response_policy.response_policy.others_messages!.unclear!.id = []; });
      });

      it('keeps the block through a dashboard edit that never mentions it', () => {
        const next = applyEditablePatch(baseline, EditablePolicySchema.parse({ routing: { salutation_reply: false } }));
        expect(next.routing.routing.unclear_follow_up).toEqual({ max_asks: 2, reply_mode: 'llm' });
      });

      it('shows the variants one per paragraph and saves them back as the same list', () => {
        const view = toEditableView(baseline);
        const stored = baseline.response_policy.response_policy.others_messages!.unclear!.id as string[];
        expect(view.response_policy.others_messages.unclear.id).toBe(stored.join('\n\n'));
        // The form posts the whole view back: the list must survive it unchanged.
        const next = applyEditablePatch(baseline, EditablePolicySchema.parse({ response_policy: { others_messages: view.response_policy.others_messages } }));
        expect(next.response_policy.response_policy.others_messages!.unclear!.id).toEqual(stored);
        expect(next.response_policy.response_policy.others_messages!.unclear_handover).toEqual(baseline.response_policy.response_policy.others_messages!.unclear_handover);
        expect(() => adapter.adaptSnapshot(next, { version: 8 })).not.toThrow();
      });

      it('turns an edited box into variants and fills the handover line for a policy that predates it', () => {
        const old = structuredClone(baseline);
        old.response_policy.response_policy.others_messages!.unclear = { id: 'Satu.', en: 'One.', zh: '一。' };
        delete old.response_policy.response_policy.others_messages!.unclear_handover;
        expect(toEditableView(old).response_policy.others_messages.unclear.id).toBe('Satu.');
        expect(toEditableView(old).response_policy.others_messages.unclear_handover.id.split('\n\n')).toHaveLength(3);
        const next = applyEditablePatch(old, EditablePolicySchema.parse({
          response_policy: { others_messages: { unclear: { id: 'Pertama?\n\nKedua?\n\n\nKetiga?' } } },
        }));
        expect(next.response_policy.response_policy.others_messages!.unclear).toEqual({ id: ['Pertama?', 'Kedua?', 'Ketiga?'], en: ['One.'], zh: ['一。'] });
        expect((next.response_policy.response_policy.others_messages!.unclear_handover!.id as string[]).length).toBe(3);
      });
    });

    it('refuses blank approved wording and absurd limits', () => {
      expect(() => EditablePolicySchema.parse({ response_policy: { categories: { SALES: { messages: { id: '   ' } } } } })).toThrow();
      expect(() => EditablePolicySchema.parse({ response_policy: { limits: { max_sentences: 0 } } })).toThrow();
      expect(() => EditablePolicySchema.parse({ response_policy: { limits: { max_characters: 99999 } } })).toThrow();
    });
  });
});
