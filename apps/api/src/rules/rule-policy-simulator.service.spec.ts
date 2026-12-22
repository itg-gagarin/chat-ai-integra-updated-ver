import { beforeAll, describe, expect, it } from 'vitest';
import { ClassifierService } from '../classifier/classifier.service';
import type { LlmService } from '../llm/llm.service';
import type { ChatMessage } from '../llm/llm.types';
import type { MessageCategory } from '@integra/shared';
import { CategoryRouterService } from '../orchestrator/category-router.service';
import { RulePolicySimulatorService } from './rule-policy-simulator.service';
import { applyEditablePatch } from './rule-policy.editable';
import type { RulePolicySnapshot } from './rule-policy.schema';
import { loadYamlSnapshot } from './testing/rule-policy.harness';

/**
 * A classifier whose first structuredChat is the category pass. `capture` only sees that first
 * call, so a spec asserting on the category prompt is not handed the SALES-only product prompt
 * that follows it.
 */
const classifierReturning = (content: Record<string, unknown>, capture?: (messages: ChatMessage[]) => void) => {
  let call = 0;
  return new ClassifierService({
    structuredChat: async (messages: ChatMessage[]) => {
      call += 1;
      if (call === 1) capture?.(messages);
      return { content: call === 1 ? content : { product_category: null, product_confidence: 'unknown', product_reason: '' } };
    },
  } as unknown as LlmService);
};

const failingClassifier = () => new ClassifierService({
  structuredChat: async () => { throw new Error('provider timeout'); },
} as unknown as LlmService);

/**
 * The simulation must never overstate what it knows. These tests pin the boundary between
 * "the AI classified this" and "you told me the category and I looked up the policy".
 */
describe('RulePolicySimulatorService', () => {
  let snapshot: RulePolicySnapshot;

  beforeAll(async () => { ({ snapshot } = await loadYamlSnapshot()); });

  describe('policy preview', () => {
    it('is used whenever the user names the category, and says why', async () => {
      const result = await new RulePolicySimulatorService().simulate(snapshot, { message: 'Butuh kayu jati 5 kubik', category: 'SALES' });

      expect(result.mode).toBe('policy_preview');
      expect(result.classification).toBeNull();
      expect(result.mode_reason_id).toMatch(/Kategori dipilih manual/);
      expect(result.mode_reason_en).toMatch(/not an AI classification/);
    });

    it('shows the deterministic outcome for the chosen category', async () => {
      const result = await new RulePolicySimulatorService().simulate(snapshot, { message: 'Halo', category: 'SALES', language: 'id' });

      expect(result.outcome).toMatchObject({
        category: 'SALES', auto_reply: true, include_pic_contact: true, forward: true, pic_category: 'SALES', reply_language: 'id',
      });
      expect(result.outcome.approved_message).toMatch(/tim Sales kami/);
      expect(result.outcome.pic_contact_line).toBe('Kontak PIC kami: Nama PIC - +62 812-0000-0000');
      expect(result.outcome.preview_text).toContain(result.outcome.approved_message!);
      expect(result.outcome.preview_text).toContain(result.outcome.pic_contact_line!);
    });

    it('does not guess: the same message previews whichever category was asked for', async () => {
      const simulator = new RulePolicySimulatorService();
      const message = 'Kami supplier kayu jati, ingin menawarkan bahan baku.';
      expect((await simulator.simulate(snapshot, { message, category: 'SUPPLIER' })).outcome.category).toBe('SUPPLIER');
      expect((await simulator.simulate(snapshot, { message, category: 'HR' })).outcome.category).toBe('HR');
      expect((await simulator.simulate(snapshot, { message, category: 'OTHERS' })).outcome.category).toBe('OTHERS');
    });

    it('shows OTHERS as silent but still forwarded, and follows the others_auto_ack switch', async () => {
      const simulator = new RulePolicySimulatorService();
      const silent = await simulator.simulate(snapshot, { message: 'Halo', category: 'OTHERS' });
      expect(silent.outcome).toMatchObject({ auto_reply: false, forward: true, include_pic_contact: false });
      expect(silent.outcome.preview_text).toBeNull();
      expect(silent.outcome.auto_reply_reason).toMatch(/tetap diteruskan/);

      const acknowledged = await simulator.simulate(
        applyEditablePatch(snapshot, { fallback: { others_auto_ack: true } }),
        // The switch only reaches reasons that may be answered, so the preview needs one.
        { message: 'Ada kasur?', category: 'OTHERS', others_reason: 'out_of_scope' },
      );
      expect(acknowledged.outcome.auto_reply).toBe(true);
      // Still no contact line: OTHERS may acknowledge, but never through a PIC contact.
      expect(acknowledged.outcome.pic_contact_line).toBeNull();
    });

    it('shows the decline an out-of-scope request would receive', async () => {
      const simulator = new RulePolicySimulatorService();
      const declined = await simulator.simulate(snapshot, {
        message: 'Ada kasur spring bed 200 unit?', category: 'OTHERS', others_reason: 'out_of_scope', confidence: 'high',
      });
      expect(declined.outcome.auto_reply).toBe(true);
      expect(declined.outcome.preview_text).toContain('tidak menyediakan barang tersebut');
      expect(declined.outcome.auto_reply_reason).toMatch(/Ditolak dengan sopan/);
      expect(declined.outcome.forward).toBe(true);
    });

    it('never shows the decline for an out-of-scope request it is not sure of', async () => {
      const simulator = new RulePolicySimulatorService();
      const unsure = await simulator.simulate(snapshot, {
        message: 'Ada kasur?', category: 'OTHERS', others_reason: 'out_of_scope', confidence: 'medium',
      });
      // The shipped acknowledgement may answer it, but never with the decline text.
      expect(unsure.outcome.preview_text ?? '').not.toContain('tidak menyediakan barang tersebut');
      const quiet = structuredClone(snapshot);
      quiet.fallback.fallback.others_auto_ack = false;
      expect((await simulator.simulate(quiet, {
        message: 'Ada kasur?', category: 'OTHERS', others_reason: 'out_of_scope', confidence: 'medium',
      })).outcome.auto_reply).toBe(false);
    });

    it('asks an unplaceable sender to say more, as the shipped policy does', async () => {
      const simulator = new RulePolicySimulatorService();
      const result = await simulator.simulate(snapshot, { message: 'kak', category: 'OTHERS', others_reason: 'unclear' });
      expect(result.outcome.auto_reply).toBe(true);
      expect(result.outcome.forward).toBe(false);
    });

    it.each(['spam', 'greeting', 'admin'] as const)('shows %s as answered by silence', async (reason) => {
      const simulator = new RulePolicySimulatorService();
      const result = await simulator.simulate(snapshot, { message: 'Promo!', category: 'OTHERS', others_reason: reason });
      expect(result.outcome.auto_reply).toBe(false);
      expect(result.outcome.auto_reply_reason).toContain(reason);
      // Kept from the General PIC by default since 2026-10-20.
      expect(result.outcome.forward).toBe(false);
    });

    it('previews a draft that switches a reason back on, and the overrides that always forward', async () => {
      const simulator = new RulePolicySimulatorService();
      const reopened = structuredClone(snapshot);
      reopened.routing.routing.others_forwards = { ...reopened.routing.routing.others_forwards, spam: true };
      expect((await simulator.simulate(reopened, { message: 'Promo!', category: 'OTHERS', others_reason: 'spam' })).outcome.forward).toBe(true);
      const flagged = await simulator.simulate(snapshot, { message: 'Promo!', category: 'OTHERS', others_reason: 'spam', flags: ['money_dispute'] });
      expect(flagged.outcome.forward).toBe(true);
      expect((await simulator.simulate(snapshot, { message: 'Ada kasur?', category: 'OTHERS', others_reason: 'out_of_scope' })).outcome.forward).toBe(true);
    });

    it('shows the file-with-no-caption reply', async () => {
      const simulator = new RulePolicySimulatorService();
      const result = await simulator.simulate(snapshot, { message: '[document]', category: 'OTHERS', others_reason: 'media_no_caption' });
      expect(result.outcome.preview_text).toContain('berkas Anda sudah kami terima');
    });

    it('shows an outsider asking about an employee getting the approved HR text without a PIC number', async () => {
      // The preview has to say this out loud: it is the one case where a category that sends its
      // contact line leaves it out, and an editor reading the matrix alone would never expect it.
      const simulator = new RulePolicySimulatorService();
      const result = await simulator.simulate(snapshot, {
        message: 'Apakah Budi bekerja di sana?', category: 'HR', flags: ['employee_inquiry'],
      });
      expect(result.outcome).toMatchObject({ auto_reply: true, include_pic_contact: false, forward: true });
      expect(result.outcome.auto_reply_reason).toMatch(/menanyakan karyawan tertentu.*teks baku/);
      expect(result.outcome.pic_contact_line).toBeNull();
      expect(result.outcome.preview_text).toBe(result.outcome.approved_message);
      expect(result.outcome.preview_text).toContain('tim HR');
    });

    it('shows a misconduct report as HR, sent to HR_MISCONDUCT, with the fallback text and no PIC number', async () => {
      const simulator = new RulePolicySimulatorService();
      const result = await simulator.simulate(snapshot, {
        message: 'Sales kalian minta DP ke rekening pribadinya.', category: 'SALES', flags: ['misconduct_report', 'employee_inquiry'],
      });
      expect(result.outcome).toMatchObject({ category: 'HR', auto_reply: true, include_pic_contact: false, forward: true, routing_key: 'HR_MISCONDUCT' });
      expect(result.outcome.auto_reply_reason).toMatch(/Laporan pelanggaran.*HR_MISCONDUCT/);
      expect(result.outcome.pic_contact_line).toBeNull();
      expect(result.outcome.preview_text).toContain('tim terkait akan menghubungi Anda');
      // Never the Sales intake or a product desk: a report is not an enquiry.
      expect(result.intake).toBeNull();
      expect(result.product).toBeNull();
    });

    it('shows a misconduct report going to Internal Audit in a draft that has it', async () => {
      const edited = applyEditablePatch(snapshot, { categories: { definitions: { INTERNAL_AUDIT: {
        label: 'Internal audit', summary: 'Audit.', includes: ['an audit schedule'], excludes: [], examples: [{ text: 'Kapan audit?', language: 'id', why: 'audit' }],
      } } } } as never);
      const result = await new RulePolicySimulatorService().simulate(edited, { message: 'x', category: 'SALES', language: 'id', flags: ['misconduct_report'] });
      expect(result.outcome).toMatchObject({ category: 'INTERNAL_AUDIT', auto_reply: true, include_pic_contact: false, forward: true, routing_key: 'INTERNAL_AUDIT_MISCONDUCT' });
      expect(result.outcome.auto_reply_reason).toMatch(/hanya diteruskan ke PIC-nya/);
      expect(result.outcome.preview_text).toContain('tim terkait akan menghubungi Anda');
      expect(result.product).toBeNull();
    });

    it('previews the draft being edited, not the committed YAML', async () => {
      const edited = applyEditablePatch(snapshot, {
        response_policy: { categories: { EXIM: { messages: { en: 'Your shipment documents are with our Export team.' } } } },
        routing: { pic_category: { EXIM: 'SALES' } },
      });
      const result = await new RulePolicySimulatorService().simulate(edited, { message: 'Please send the COO', category: 'EXIM', language: 'en' });
      expect(result.outcome.approved_message).toBe('Your shipment documents are with our Export team.');
      expect(result.outcome.pic_category).toBe('SALES');
    });

    it('warns when the approved wording no longer fits the configured limit', async () => {
      const edited = applyEditablePatch(snapshot, {
        response_policy: { limits: { max_characters: 80 } },
      });
      const result = await new RulePolicySimulatorService().simulate(edited, { message: 'Halo', category: 'SALES' });
      expect(result.outcome.warnings[0]).toMatch(/melewati batas 80/);
    });

    it('is what happens when no classifier is wired in at all', async () => {
      const result = await new RulePolicySimulatorService(undefined).simulate(snapshot, { message: 'Halo' });
      expect(result.mode).toBe('policy_preview');
      expect(result.mode_reason_id).toMatch(/Klasifikasi AI tidak tersedia/);
      expect(result.outcome.category).toBe('OTHERS');
    });
  });

  describe('product routing in the simulation', () => {
    const preview = (input: Parameters<RulePolicySimulatorService['simulate']>[1]) =>
      new RulePolicySimulatorService().simulate(snapshot, input);

    it('shows the product desk when the chosen product resolves', async () => {
      const result = await preview({ message: 'Butuh 50 pintu hotel', category: 'SALES', product_category: 'DOORS', product_confidence: 'high' });
      expect(result.product).toMatchObject({
        detected_code: 'DOORS', detected_label: 'Pintu', routing_key: 'SALES_DOORS',
        fallback_to_general: false, fallback_reason: null,
      });
    });

    it('explains the fallback in words a business user can act on', async () => {
      const unstaffed = await preview({ message: 'Butuh pintu', category: 'SALES', product_category: 'DOORS', product_confidence: 'low' });
      expect(unstaffed.product).toMatchObject({
        routing_key: 'SALES', fallback_to_general: true, fallback_reason: 'confidence_below_minimum',
      });
      expect(unstaffed.product!.fallback_explanation_id).toMatch(/kurang yakin/);

      const unmapped = await preview({ message: 'Butuh kapal', category: 'SALES', product_category: 'SPACESHIPS', product_confidence: 'high' });
      expect(unmapped.product!.fallback_reason).toBe('unmapped_product');
      expect(unmapped.product!.fallback_explanation_id).toMatch(/tidak ada di daftar grup/);

      const none = await preview({ message: 'Halo', category: 'SALES' });
      expect(none.product!.fallback_reason).toBe('no_product_detected');
    });

    it('reports the archived group by name while still falling back', async () => {
      const archived = applyEditablePatch(snapshot, {
        product_routing: {
          groups: snapshot.product_routing.product_routing.groups.map((group) =>
            (group.code === 'DOORS' ? { ...group, active: false } : { ...group })),
        },
      });
      const result = await new RulePolicySimulatorService().simulate(archived, {
        message: 'Butuh pintu', category: 'SALES', product_category: 'DOORS', product_confidence: 'high',
      });
      expect(result.product).toMatchObject({ detected_label: 'Pintu', fallback_reason: 'group_inactive', routing_key: 'SALES' });
    });

    it('surfaces the configured confidence floor so the threshold is visible', async () => {
      const strict = applyEditablePatch(snapshot, { product_routing: { minimum_confidence: 'high' } });
      const result = await new RulePolicySimulatorService().simulate(strict, {
        message: 'Butuh pintu', category: 'SALES', product_category: 'DOORS', product_confidence: 'medium',
      });
      expect(result.product).toMatchObject({ minimum_confidence: 'high', fallback_reason: 'confidence_below_minimum' });
    });

    it.each(['HR', 'SUPPLIER', 'JOB', 'EXIM', 'OTHERS'] as const)('omits the product block entirely for %s', async (category) => {
      const result = await preview({ message: 'pesan uji', category, product_category: 'DOORS', product_confidence: 'high' });
      expect(result.product).toBeNull();
    });

    it('names the retrieval filter the product decision was restricted to', async () => {
      const result = await preview({ message: 'Butuh pintu', category: 'SALES', product_category: 'DOORS', product_confidence: 'high' });
      expect(result.product!.evidence_filter).toEqual({ category: 'PRODUCT_CATALOG', department: 'SALES' });
      // A hand-picked category consults no evidence, so there is none to show.
      expect(result.product!.evidence).toEqual([]);
    });

    it('previews the draft groups, not the committed ones', async () => {
      const edited = applyEditablePatch(snapshot, {
        product_routing: {
          groups: [
            ...snapshot.product_routing.product_routing.groups.map((group) => ({ ...group })),
            { code: 'RATTAN_LAMPS', label: 'Lampu Rotan', description: 'Lampu rotan.', examples: ['Lampu rotan'], retrieval_terms: ['lampu'], routing_key: 'SALES_RATTAN_LAMPS', active: true },
          ],
        },
      });
      const result = await new RulePolicySimulatorService().simulate(edited, {
        message: 'Lampu gantung rotan', category: 'SALES', product_category: 'RATTAN_LAMPS', product_confidence: 'high',
      });
      expect(result.product).toMatchObject({ routing_key: 'SALES_RATTAN_LAMPS', detected_label: 'Lampu Rotan', fallback_reason: null });
    });
  });

  describe('LLM classification', () => {
    it('runs the real classifier against the draft category definitions', async () => {
      let systemPrompt = '';
      const edited = applyEditablePatch(snapshot, {
        categories: { purchase_policy: 'Pembelian furnitur kantor selalu SALES, apa pun jumlahnya.' },
      });
      const classifier = classifierReturning(
        { category: 'SALES', language: 'id', confidence: 'high', has_cv: false, needs_manual_review: false, summary: 'Ingin membeli meja.' },
        (messages) => { systemPrompt = messages[0]!.content; },
      );

      const result = await new RulePolicySimulatorService(classifier).simulate(edited, { message: 'Saya ingin membeli 100 meja kantor.' });

      expect(result.mode).toBe('llm_classification');
      expect(result.mode_reason_id).toMatch(/definisi kategori dari draft ini/);
      expect(result.mode_reason_en).toMatch(/can differ between runs/);
      expect(result.classification).toMatchObject({ category: 'SALES', language: 'id', confidence: 'high', summary: 'Ingin membeli meja.' });
      expect(result.outcome).toMatchObject({ category: 'SALES', auto_reply: true, forward: true });
      expect(systemPrompt).toContain('Pembelian furnitur kantor selalu SALES, apa pun jumlahnya.');
    });

    it('applies the same low-confidence hand-off the pipeline applies', async () => {
      const classifier = classifierReturning(
        { category: 'SALES', language: 'id', confidence: 'low', has_cv: false, needs_manual_review: false, summary: 'Tidak jelas.' },
      );
      const result = await new RulePolicySimulatorService(classifier).simulate(snapshot, { message: 'Halo' });
      expect(result.classification).toMatchObject({ category: 'OTHERS', confidence: 'low', needs_manual_review: true });
      // Filed as unclear, so it is asked to say more; still forwarded, because the classifier's
      // real guess was a business category.
      expect(result.outcome).toMatchObject({ category: 'OTHERS', auto_reply: true, forward: true });
    });

    it('reports has_cv from attachment metadata, the way the pipeline does', async () => {
      const classifier = classifierReturning(
        { category: 'JOB', language: 'id', confidence: 'high', has_cv: false, needs_manual_review: false, summary: 'Lamaran.' },
      );
      const result = await new RulePolicySimulatorService(classifier).simulate(snapshot, { message: 'CV saya terlampir', has_cv: true });
      expect(result.classification).toMatchObject({ category: 'JOB', has_cv: true });
      expect(result.outcome.approved_message).toContain('https://career.integragroup-indonesia.com/career');
    });

    it('falls back to a labelled policy preview when the provider is unreachable, never a silent OTHERS', async () => {
      const result = await new RulePolicySimulatorService(failingClassifier()).simulate(snapshot, { message: 'Butuh kayu jati' });

      expect(result.mode).toBe('policy_preview');
      expect(result.classification).toBeNull();
      expect(result.mode_reason_id).toMatch(/Klasifikasi AI gagal \(provider timeout\)/);
      expect(result.mode_reason_en).toMatch(/AI classification failed/);
      expect(result.outcome.category).toBe('OTHERS');
    });
  });
});

/**
 * The simulation and the pipeline must answer the same question the same way.
 *
 * They are separate implementations on purpose — the simulator reads a DRAFT snapshot, the router
 * reads the live registry — and that is exactly how the two drifted apart once already: the
 * simulator went on previewing the pre-intake behaviour long after the router had changed, so an
 * editor checking their work was shown something that no longer happened.
 */
describe('the simulator against the router it mirrors', () => {
  let snapshot: RulePolicySnapshot;

  beforeAll(async () => { ({ snapshot } = await loadYamlSnapshot()); });

  const router = () => {
    const rules = { getPolicy: (kind: string) => structuredClone(POLICY_BY_KIND(snapshot)[kind]) };
    const pic = {
      resolveByKey: async () => null,
      resolveChainByKey: async () => [],
      resolve: async () => null,
    };
    return new CategoryRouterService(pic as never, rules as never);
  };

  const POLICY_BY_KIND = (source: RulePolicySnapshot): Record<string, unknown> => ({
    EXECUTABLE: source.routing,
    CATEGORY_POLICY: source.categories,
    RESPONSE_POLICY: source.response_policy,
    FALLBACK_POLICY: source.fallback,
    PRODUCT_ROUTING: source.product_routing,
  });

  const cases: Array<{ name: string; category: MessageCategory; signal: Record<string, unknown> }> = [
    { name: 'an ordinary SALES enquiry', category: 'SALES', signal: {} },
    { name: 'an HR message', category: 'HR', signal: {} },
    { name: 'a JOB application', category: 'JOB', signal: {} },
    { name: 'an out-of-scope request we are sure about', category: 'OTHERS', signal: { others_reason: 'out_of_scope', confidence: 'high' } },
    { name: 'an out-of-scope request we are unsure about', category: 'OTHERS', signal: { others_reason: 'out_of_scope', confidence: 'medium' } },
    { name: 'spam', category: 'OTHERS', signal: { others_reason: 'spam', confidence: 'high' } },
    { name: 'a bare greeting', category: 'OTHERS', signal: { others_reason: 'greeting', confidence: 'low' } },
    { name: 'a file with no caption', category: 'OTHERS', signal: { others_reason: 'media_no_caption', confidence: 'high' } },
    { name: 'an outsider asking about an employee', category: 'HR', signal: { flags: ['employee_inquiry'], confidence: 'high' } },
    { name: 'a misconduct report filed under Sales by mistake', category: 'SALES', signal: { flags: ['misconduct_report'], confidence: 'high' } },
    { name: 'a misconduct report that also asks about the employee', category: 'HR', signal: { flags: ['employee_inquiry', 'misconduct_report'], confidence: 'high' } },
    { name: 'an angry customer', category: 'SALES', signal: { flags: ['money_dispute'], confidence: 'high' } },
  ];

  it.each(cases)('agrees on $name', async ({ category, signal }) => {
    const simulated = await new RulePolicySimulatorService().simulate(snapshot, { message: 'pesan uji', category, ...signal });
    const routed = await router().route(category, undefined, signal as never);

    expect({
      auto_reply: simulated.outcome.auto_reply,
      include_pic_contact: simulated.outcome.include_pic_contact,
      forward: simulated.outcome.forward,
    }).toEqual({
      auto_reply: routed.auto_reply,
      include_pic_contact: routed.include_pic_contact,
      forward: routed.forward,
    });
  });
});
