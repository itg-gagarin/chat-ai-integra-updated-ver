import { writtenQuestion } from '../intake/checklist-defaults';
import { Inject, Injectable, Logger, Optional, forwardRef } from '@nestjs/common';
import {
  OTHERS_REPLY_REASONS, PRODUCT_ROUTING_CATEGORY,
  type MessageCategory, type MessageFlag, type OthersReason,
} from '@integra/shared';
import { ClassifierService } from '../classifier/classifier.service';
import { replyFlag } from '../orchestrator/category-router.service';
import { AUDIT_CATEGORY, categoryForFlags, misconductDeskFor, reportsMisconduct } from '../orchestrator/misconduct-report';
import { SalesIntakeService } from '../intake/sales-intake.service';
import { storedExamples } from '../labels/label-examples.prompt';
import type { RetrievalHit } from '../rag/retrieval.service';
import { CareerLinkService, withCareerLink } from '../settings/career-link.service';
import { ProductRouterService, type ProductFallbackReason, type ProductGroup } from './product-router.service';
import {
  CAREER_LINK, DEFAULT_MISCONDUCT_REPORT_MESSAGES, DEFAULT_OTHERS_FORWARDS, DEFAULT_OTHERS_MESSAGES, variantsOf, type ReplyMode, type RulePolicySnapshot,
} from './rule-policy.schema';

/** What the preview knows about the message beyond its category. */
interface ReplySignalPreview {
  others_reason?: OthersReason | null;
  flags?: MessageFlag[];
  confidence?: 'high' | 'medium' | 'low';
  is_complaint?: boolean;
  has_attachment?: boolean;
  low_confidence_guess?: MessageCategory | null;
  classification_failed?: boolean;
}

/** The two reasons that may ever carry a reply; the other four have no text to send. */
type RepliableOthersReason = (typeof OTHERS_REPLY_REASONS)[number];

/** Mirrors CategoryRouterService: the three reasons a policy may switch on, and their default. */
const DEFAULT_OTHERS_REPLIES: Record<OthersReason, boolean> = {
  out_of_scope: true, media_no_caption: true, spam: false, greeting: false, admin: false, unclear: false,
};

export type SimulationMode = 'llm_classification' | 'policy_preview';
export type ReplyLanguage = 'id' | 'en' | 'zh';
export type ProductConfidence = 'high' | 'medium' | 'low' | 'unknown';

/** Why the general Sales desk was used, in the words a business user needs. */
const FALLBACK_EXPLANATION_ID: Record<ProductFallbackReason, string> = {
  not_sales: 'Pesan ini bukan kategori SALES, jadi rute produk tidak berlaku.',
  product_routing_disabled: 'Rute produk sedang dimatikan, jadi semua pesan SALES ke tim Sales umum.',
  no_product_detected: 'AI tidak menemukan grup produk yang cocok untuk pesan ini.',
  confidence_below_minimum: 'AI kurang yakin dengan grup produknya, di bawah ambang minimum yang diatur.',
  unmapped_product: 'Kode produk yang terdeteksi tidak ada di daftar grup yang dipublikasikan.',
  group_inactive: 'Grup produk ini sudah diarsipkan, jadi pesannya kembali ke tim Sales umum.',
  no_active_pic_in_group: 'Belum ada PIC aktif di tim produk ini. Tambahkan PIC-nya di menu Settings.',
};

export interface SimulateInput {
  message: string;
  /** Chosen by the user. When present the classifier is skipped and the policy alone is shown. */
  category?: MessageCategory;
  language?: ReplyLanguage;
  has_cv?: boolean;
  /**
   * OTHERS only. Which of the six piles the message would land in, which is what decides whether
   * the sender hears anything: two of them are answered and four are not.
   */
  others_reason?: OthersReason | null;
  /**
   * Warning labels. `employee_inquiry` limits the reply to the approved wording, without a PIC
   * number. `misconduct_report` files the message with the desk reports go to, and has the
   * reply written by the AI without a PIC number; it beats `employee_inquiry`.
   */
  flags?: MessageFlag[];
  /** Used in preview mode; a decline needs high confidence, so the preview must be able to say so. */
  confidence?: 'high' | 'medium' | 'low';
  /** Chosen by the user in policy-preview mode, to see where a given product would land. */
  product_category?: string | null;
  product_confidence?: 'high' | 'medium' | 'low' | 'unknown';
}

/** What the simulation says about the product half of a SALES decision. */
export interface SimulationProduct {
  detected_code: string | null;
  detected_label: string | null;
  confidence: 'high' | 'medium' | 'low' | 'unknown';
  reason: string;
  /** The desk the message ends at, product or general. */
  routing_key: string;
  fallback_to_general: boolean;
  fallback_reason: ProductFallbackReason | null;
  fallback_explanation_id: string | null;
  minimum_confidence: 'high' | 'medium';
  /** The catalogue excerpts the product decision was allowed to see, for inspection. */
  evidence: Array<{ excerpt: string; score: number; source: string | null }>;
  evidence_filter: Record<string, string>;
}

export interface SimulationOutcome {
  category: MessageCategory;
  auto_reply: boolean;
  auto_reply_reason: string;
  include_pic_contact: boolean;
  forward: boolean;
  pic_category: MessageCategory;
  /** Set when the desk is not the category's own: the reports desk for a report of misconduct. */
  routing_key?: string;
  reply_language: ReplyLanguage;
  tone: string;
  /** ai: worded by the model from the approved text. exact: the approved text as written. */
  reply_mode: ReplyMode;
  approved_message: string | null;
  pic_contact_line: string | null;
  /** The approved template plus the contact line — what the live reply is worded from. */
  preview_text: string | null;
  limits: { max_sentences: number; max_characters: number; emoji: boolean };
  warnings: string[];
}

/**
 * What happens to a SALES enquiry BEFORE the routing matrix applies.
 *
 * Kept separate from `outcome` on purpose: the matrix below still describes what the policy says
 * about SALES, while this says that none of it happens yet, because the assistant asks first.
 * Without it the preview shows an acknowledgement and a PIC contact that the sender would not
 * receive for another three messages.
 */
export interface SimulationIntake {
  enabled: boolean;
  /** The first thing the buyer is actually sent, lead-in and question together. */
  first_message: string | null;
  note_id: string;
  note_en: string;
}

export interface SimulationResult {
  mode: SimulationMode;
  mode_reason_id: string;
  mode_reason_en: string;
  classification: {
    category: MessageCategory; language: ReplyLanguage; confidence: 'high' | 'medium' | 'low';
    needs_manual_review: boolean; has_cv: boolean; summary: string;
    /** Approved corrections the classifier was shown as examples (2026-11-04). */
    labelled_examples: Array<{ id: string; similarity: number }>;
  } | null;
  outcome: SimulationOutcome;
  /** Null for a non-SALES outcome, where product routing does not apply. */
  product: SimulationProduct | null;
  /** Null unless this is a SALES enquiry, which is collected before it is forwarded. */
  intake: SimulationIntake | null;
}

/** A stand-in so the contact line can be rendered without reaching into the PIC registry. */
const SAMPLE_PIC = { name: 'Nama PIC', number: '+62 812-0000-0000' };

/**
 * Shows what a draft policy would do with one sample message.
 *
 * Two modes, and the difference is never blurred:
 *
 *   llm_classification — the real classifier runs, with the DRAFT category definitions in its
 *     system prompt instead of the live ones. What comes back is a genuine classification of the
 *     draft, subject to the same model non-determinism as production.
 *
 *   policy_preview — no classification happens at all. The category is the one the user picked,
 *     and only the deterministic half is shown: which PIC category it routes to, whether it
 *     auto-replies, and the approved wording. There is deliberately no keyword matching anywhere
 *     in this file — a keyword guess dressed up as a classification would teach an editor that
 *     the bot behaves in a way it does not.
 */
@Injectable()
export class RulePolicySimulatorService {
  private readonly logger = new Logger(RulePolicySimulatorService.name);

  constructor(
    @Optional() @Inject(forwardRef(() => ClassifierService)) private readonly classifier?: ClassifierService,
    @Optional() @Inject(forwardRef(() => SalesIntakeService)) private readonly sales?: SalesIntakeService,
    @Optional() private readonly careerLinks?: CareerLinkService,
  ) {}

  async simulate(snapshot: RulePolicySnapshot, input: SimulateInput): Promise<SimulationResult> {
    if (input.category) {
      return this.preview(snapshot, input.category, input.language ?? this.fallbackLanguage(snapshot), null,
        'Kategori dipilih manual, jadi ini hanya pratinjau kebijakan — bukan hasil klasifikasi AI.',
        'The category was chosen by hand, so this is a deterministic policy preview — not an AI classification.',
        { code: input.product_category ?? null, confidence: input.product_confidence ?? 'unknown', reason: '' },
        { others_reason: input.others_reason ?? null, flags: input.flags ?? [], confidence: input.confidence ?? 'high' });
    }

    if (!this.classifier) {
      return this.preview(snapshot, 'OTHERS', input.language ?? this.fallbackLanguage(snapshot), null,
        'Klasifikasi AI tidak tersedia di lingkungan ini. Pilih kategori untuk melihat pratinjau kebijakan.',
        'AI classification is unavailable in this environment. Pick a category to see the deterministic policy preview.');
    }

    try {
      // The catalogue is retrieved here rather than inside the classifier so the same excerpts can
      // be shown back to the editor — a simulation that hid its evidence would be unauditable.
      const groups = this.activeGroups(snapshot);
      const evidence = groups.length ? await this.classifier.retrieveProductEvidence(input.message, groups) : { context: '', hits: [] };

      const classification = await this.classifier.classifyMessage({
        message: input.message,
        attachment: input.has_cv ? { type: 'document', mime_type: 'application/pdf', filename: 'cv.pdf' } : null,
        // The point of the exercise: classify against the wording being edited, not the live one.
        policy_override: snapshot.categories,
        strict: true,
        product_groups: groups,
        product_context: evidence,
      });
      const outcome = this.outcome(snapshot, classification.category, classification.language as ReplyLanguage, {
        others_reason: classification.others_reason,
        flags: classification.flags,
        confidence: classification.confidence,
        is_complaint: classification.is_complaint,
        has_attachment: Boolean(input.has_cv),
        low_confidence_guess: classification.low_confidence_guess ?? null,
        classification_failed: classification.classification_failed ?? false,
      });
      return {
        mode: 'llm_classification',
        mode_reason_id: 'Klasifikasi dijalankan oleh AI memakai definisi kategori dari draft ini. Hasil model bisa berbeda antar percobaan.',
        mode_reason_en: 'The AI classifier ran using this draft\'s category definitions. Model output can differ between runs.',
        classification: {
          category: classification.category, language: classification.language as ReplyLanguage,
          confidence: classification.confidence, needs_manual_review: classification.needs_manual_review,
          has_cv: classification.has_cv, summary: classification.summary,
          labelled_examples: storedExamples(classification),
        },
        outcome,
        product: this.product(snapshot, classification.category, {
          code: classification.product_category,
          confidence: classification.product_confidence,
          reason: classification.product_reason,
        }, evidence.hits),
        intake: this.intake(snapshot, classification.category, classification.language as ReplyLanguage, classification.flags),
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Draft simulation could not classify; falling back to policy preview: ${reason}`);
      return this.preview(snapshot, 'OTHERS', input.language ?? this.fallbackLanguage(snapshot), null,
        `Klasifikasi AI gagal (${reason}). Yang ditampilkan hanya pratinjau kebijakan untuk kategori OTHERS.`,
        `AI classification failed (${reason}). Only the deterministic policy preview for OTHERS is shown.`);
    }
  }

  private preview(
    snapshot: RulePolicySnapshot, chosen: MessageCategory, language: ReplyLanguage,
    classification: SimulationResult['classification'], reasonId: string, reasonEn: string,
    product: { code: string | null; confidence: ProductConfidence; reason: string } = { code: null, confidence: 'unknown', reason: '' },
    signal: ReplySignalPreview = {},
  ): SimulationResult {
    // A report of misconduct is HR's or Internal Audit's whichever category was picked, exactly as the classifier and the
    // router file it, so the product and intake halves must not run for the category picked either.
    const category = categoryForFlags(chosen, signal.flags, misconductDeskFor(snapshot.categories, chosen));
    return {
      mode: 'policy_preview',
      mode_reason_id: reasonId,
      mode_reason_en: reasonEn,
      classification,
      outcome: this.outcome(snapshot, category, language, signal),
      intake: this.intake(snapshot, category, language, signal?.flags),
      product: this.product(snapshot, category, product, []),
    };
  }

  /** The active product groups of the DRAFT, which is what the simulation must be judged against. */
  private activeGroups(snapshot: RulePolicySnapshot): ProductGroup[] {
    const policy = snapshot.product_routing.product_routing;
    return policy.enabled ? policy.groups.filter((group) => group.active) : [];
  }

  /**
   * Replays ProductRouterService's decision against the draft, and explains it.
   *
   * PIC staffing is deliberately not consulted: the simulation runs against a draft policy, and a
   * desk that is unstaffed today may be staffed by the time it is published. The explanation says
   * so, rather than showing a fallback that would not happen.
   */
  private product(
    snapshot: RulePolicySnapshot, category: MessageCategory,
    detected: { code: string | null; confidence: ProductConfidence; reason: string },
    hits: RetrievalHit[],
  ): SimulationProduct | null {
    if (category !== PRODUCT_ROUTING_CATEGORY) return null;

    const policy = snapshot.product_routing.product_routing;
    const resolution = new ProductRouterService({
      getPolicy: () => structuredClone(snapshot.product_routing),
    } as never).resolve({ category, product_category: detected.code, product_confidence: detected.confidence });
    const group = policy.groups.find((candidate) => candidate.code === detected.code) ?? null;

    return {
      detected_code: detected.code,
      detected_label: group?.label ?? null,
      confidence: detected.confidence,
      reason: detected.reason,
      routing_key: resolution.routing_key,
      fallback_to_general: resolution.fallback_reason !== null,
      fallback_reason: resolution.fallback_reason,
      fallback_explanation_id: resolution.fallback_reason ? FALLBACK_EXPLANATION_ID[resolution.fallback_reason] : null,
      minimum_confidence: policy.minimum_confidence,
      evidence: hits.slice(0, 6).map((hit) => ({
        excerpt: hit.document.pageContent.slice(0, 400),
        score: Math.round(hit.score * 100) / 100,
        source: (hit.metadata?.document_title as string | undefined) ?? (hit.metadata?.document_id as string | undefined) ?? null,
      })),
      evidence_filter: { category: 'PRODUCT_CATALOG', department: 'SALES' },
    };
  }

  /**
   * The deterministic half, read straight out of the draft. This mirrors CategoryRouterService
   * exactly — including the one place a category's behaviour is not fixed by routing alone:
   * OTHERS acknowledges only while fallback.others_auto_ack is on.
   */
  private outcome(
    snapshot: RulePolicySnapshot, category: MessageCategory, language: ReplyLanguage,
    signal: ReplySignalPreview = {},
  ): SimulationOutcome {
    const routing = snapshot.routing.routing.rules.find((rule) => rule.category === category);
    const response = snapshot.response_policy.response_policy;
    const entry = response.categories[category];
    const othersAutoAck = snapshot.fallback.fallback.others_auto_ack;

    // The same precedence as CategoryRouterService (replyFlag): a report of misconduct beats a
    // question about an employee. Neither reply carries a PIC number.
    const flag = replyFlag(signal.flags);
    const privacy = flag === 'employee_inquiry';
    const misconduct = flag === 'misconduct_report';
    const othersReply = category === 'OTHERS' ? this.othersReply(snapshot, signal) : null;

    const configuredAutoReply = routing?.auto_reply ?? false;
    const blanketAck = category === 'OTHERS' && othersAutoAck && this.repliable(signal.others_reason);
    const autoReply = configuredAutoReply || misconduct || Boolean(othersReply) || blanketAck;
    const includeContact = privacy || misconduct ? false : routing?.include_pic_contact ?? false;
    // An OTHERS reply is one of the two stock texts, sent verbatim; every other category is
    // worded from its approved template. A report is answered by the AI, and this is its fallback.
    const template = misconduct
      ? response.misconduct_report?.[language] ?? response.misconduct_report?.id ?? DEFAULT_MISCONDUCT_REPORT_MESSAGES[language]
      : othersReply
      // The unclear question is a list of variants; the preview shows the first one.
      ? variantsOf(response.others_messages?.[othersReply]?.[language])[0] ?? variantsOf(response.others_messages?.[othersReply]?.id)[0]
        ?? DEFAULT_OTHERS_MESSAGES[othersReply][language] ?? DEFAULT_OTHERS_MESSAGES[othersReply].id
      : entry?.messages?.[language] ?? entry?.messages?.id ?? null;
    // The preview shows the link that will actually go out: the one in Settings.
    const approved = template ? withCareerLink(template, this.careerLinks?.current() ?? CAREER_LINK) : null;
    const contactLine = includeContact && autoReply
      ? (response.pic_contact_line[language] ?? response.pic_contact_line.id)
        .replaceAll('{name}', SAMPLE_PIC.name).replaceAll('{number}', SAMPLE_PIC.number)
      : null;

    const preview = autoReply && approved ? [approved, contactLine].filter(Boolean).join('\n\n') : null;
    const warnings: string[] = [];
    if (preview && preview.length > response.limits.max_characters) {
      warnings.push(`Teks contoh ${preview.length} karakter, melewati batas ${response.limits.max_characters}. Balasan asli ditulis ulang oleh AI agar muat.`);
    }
    if (configuredAutoReply && !routing?.forward.enabled) {
      warnings.push('Pesan ini dibalas tetapi tidak diteruskan ke siapa pun. Pastikan teks balasannya tidak menjanjikan tindak lanjut.');
    }
    if (!approved && autoReply) warnings.push(`Belum ada teks balasan untuk ${category} dalam bahasa ${language}.`);

    return {
      category,
      auto_reply: autoReply,
      auto_reply_reason: this.replyReason({
        category, privacy: privacy && autoReply && !othersReply, misconduct: misconduct && autoReply,
        othersReply, blanketAck, configuredAutoReply, signal,
      }),
      include_pic_contact: includeContact,
      forward: category === 'OTHERS'
        ? !this.othersForwardWithheld(snapshot, signal)
        : (routing?.forward.enabled ?? true) || misconduct || this.needsPerson(signal),
      pic_category: (routing?.forward.pic_category ?? category) as MessageCategory,
      ...(misconduct ? { routing_key: misconductDeskFor(snapshot.categories, category).routing_key } : {}),
      reply_language: language,
      tone: entry?.tone ?? '',
      reply_mode: routing?.reply_mode ?? 'ai',
      approved_message: approved,
      pic_contact_line: contactLine,
      preview_text: preview,
      limits: { ...response.limits },
      warnings,
    };
  }

  /**
   * What a SALES enquiry meets first.
   *
   * The intake policy lives in rule/sales-intake.yaml, which is deliberately not part of a
   * published snapshot — so this reads the live one and says so. It is the one part of the
   * preview that does not belong to the draft being edited.
   */
  private intake(snapshot: RulePolicySnapshot, category: MessageCategory, language: ReplyLanguage, flags?: readonly string[] | null): SimulationIntake | null {
    if (category !== PRODUCT_ROUTING_CATEGORY) {
      const checklist = snapshot.sales_intake?.sales_intake.checklists?.[category];
      const first = checklist?.enabled ? checklist.fields[0] : undefined;
      if (!checklist || !first) return null;
      const first_message = `${checklist.messages.opening[language] ?? checklist.messages.opening.id} ${writtenQuestion(first, language)}`;
      if (category === AUDIT_CATEGORY) {
        // Only somebody reporting misconduct is asked (sales-intake.service.ts).
        if (!reportsMisconduct(flags)) return null;
        return {
          enabled: true,
          first_message,
          note_id: 'Laporan lewat WhatsApp ditanyai dulu satu per satu dengan kalimat AI, lalu diteruskan ke PIC bersama jawabannya, atau setelah 1 jam tanpa jawaban. Lewat email laporan langsung diteruskan, dan pertanyaannya ikut di balasannya.',
          note_en: 'A report on WhatsApp is asked its questions one at a time, worded by the AI, then forwarded with the answers, or after 1 hour without one. By email it is forwarded at once, and the answer asks them all.',
        };
      }
      return {
        enabled: true,
        first_message,
        note_id: `Pesan ${category} ditanyai dulu menurut daftarnya, satu per satu dengan kalimat AI, dan belum ada yang diteruskan ke PIC. Balasan di bawah dikirim bila pesannya komplain atau berlabel peringatan.`,
        note_en: `A ${category} message is asked its checklist first, one question at a time and worded by the AI, and nothing reaches a PIC yet. The reply below is what a complaint or a flagged message gets instead.`,
      };
    }
    // The draft's own intake document when it carries one; otherwise the live policy, which is
    // what a version published before the document existed actually runs on.
    const drafted = snapshot.sales_intake?.sales_intake;
    if (drafted) return this.intakeFromDocument(drafted, language);
    if (!this.sales?.enabled()) {
      return {
        enabled: false, first_message: null,
        note_id: 'Pengumpulan kebutuhan Sales sedang dimatikan, jadi pesan SALES langsung dibalas dan diteruskan.',
        note_en: 'The Sales intake is switched off, so a SALES message is acknowledged and forwarded straight away.',
      };
    }
    const first = this.sales.fieldsFor('short')[0];
    const question = first ? (first.questions[language] ?? first.questions.id) : null;
    return {
      enabled: true,
      first_message: question ? `${this.sales.message('opening', language)} ${question}` : null,
      note_id: 'Pesan SALES dikumpulkan dulu: pengirim ditanya satu per satu, dan belum ada apa pun yang diteruskan ke PIC. Balasan dan kontak PIC di bawah baru dikirim saat penyerahan.',
      note_en: 'A SALES message is collected first: the sender is asked one question at a time and nothing reaches a PIC yet. The reply and contact below are what the handover sends.',
    };
  }

  /** The same preview, built from a document rather than from the running service. */
  private intakeFromDocument(
    document: NonNullable<RulePolicySnapshot['sales_intake']>['sales_intake'],
    language: ReplyLanguage,
  ): SimulationIntake {
    if (!document.enabled) {
      return {
        enabled: false, first_message: null,
        note_id: 'Pengumpulan kebutuhan Sales dimatikan pada draf ini, jadi pesan SALES langsung dibalas dan diteruskan.',
        note_en: 'This draft switches the Sales intake off, so a SALES message is acknowledged and forwarded straight away.',
      };
    }
    const first = document.fields.find((field) => field.scope !== 'full');
    const question = first ? (first.questions[language] ?? first.questions.id) : null;
    const opening = document.messages.opening[language] ?? document.messages.opening.id;
    return {
      enabled: true,
      first_message: question ? `${opening} ${question}` : null,
      note_id: 'Pesan SALES dikumpulkan dulu: pengirim ditanya satu per satu, dan belum ada apa pun yang diteruskan ke PIC. Balasan dan kontak PIC di bawah baru dikirim saat penyerahan.',
      note_en: 'A SALES message is collected first: the sender is asked one question at a time and nothing reaches a PIC yet. The reply and contact below are what the handover sends.',
    };
  }

  /**
   * Which stock reply an OTHERS message earns in this draft, or null for silence. Mirrors
   * CategoryRouterService.othersReply, against the draft's own routing document rather than the
   * published one — that is the whole point of a simulation.
   */
  private othersReply(snapshot: RulePolicySnapshot, signal: ReplySignalPreview): RepliableOthersReason | null {
    const reason = signal.others_reason ?? null;
    if (!this.repliable(reason)) return null;
    const configured = snapshot.routing.routing.others_replies?.[reason];
    if ((configured ?? DEFAULT_OTHERS_REPLIES[reason]) !== true) return null;
    // Turning a customer away on an uncertain reading is the one mistake nobody ever hears about.
    if (reason === 'out_of_scope' && (signal.confidence ?? 'high') !== 'high') return null;
    return reason;
  }

  /**
   * Whether an OTHERS message stays on the dashboard in this draft. Mirrors
   * CategoryRouterService.othersForwardWithheld against the draft's own `others_forwards`.
   */
  private othersForwardWithheld(snapshot: RulePolicySnapshot, signal: ReplySignalPreview): boolean {
    const reason = signal.others_reason;
    if (!reason) return false;
    if (this.needsPerson(signal)) return false;
    if (signal.low_confidence_guess && signal.low_confidence_guess !== 'OTHERS') return false;
    const configured = snapshot.routing.routing.others_forwards?.[reason];
    return (configured ?? DEFAULT_OTHERS_FORWARDS[reason]) === false;
  }

  /** Mirrors CategoryRouterService.needsPerson: forwarded whatever the switches say. */
  private needsPerson(signal: ReplySignalPreview): boolean {
    return Boolean(signal.classification_failed || signal.has_attachment || signal.is_complaint || signal.flags?.length);
  }

  private repliable(reason?: OthersReason | null): reason is RepliableOthersReason {
    return Boolean(reason) && OTHERS_REPLY_REASONS.includes(reason as RepliableOthersReason);
  }

  /** Said in the words the person reading the preview needs, not in field names. */
  private replyReason(input: {
    category: MessageCategory; privacy: boolean; misconduct: boolean; othersReply: RepliableOthersReason | null;
    blanketAck: boolean; configuredAutoReply: boolean; signal: ReplySignalPreview;
  }): string {
    if (input.misconduct) {
      return (input.category === AUDIT_CATEGORY
        ? 'Laporan pelanggaran (fraud, kebocoran data, atau jenisnya belum jelas): masuk INTERNAL_AUDIT dan hanya diteruskan ke PIC-nya. Bila belum ada, tidak dikirim ke tim lain dan muncul peringatan. '
        : 'Laporan pelanggaran: masuk HR, diteruskan ke PIC pelanggaran (HR_MISCONDUCT), atau ke PIC HR bila belum ada. ')
        + 'Balasan ditulis AI mengikuti teks baku di bawah, tanpa nomor PIC: terima kasih, laporan diterima dan akan ditangani, tim terkait akan menghubungi pelapor. '
        + 'AI boleh menambah satu kalimat singkat kepedulian, tanpa berlebihan, dan tidak meminta tambahan data. '
        + 'Bila tulisannya gagal pemeriksaan, teks baku di bawah yang dikirim.';
    }
    if (input.privacy) {
      return 'Pihak luar menanyakan karyawan tertentu: dibalas dengan teks baku apa adanya (bukan tulisan AI), tanpa nomor PIC. Pesan tetap diteruskan ke HR.';
    }
    if (input.othersReply === 'out_of_scope') return 'Ditolak dengan sopan karena barangnya di luar lini Integra, dan hanya saat AI sangat yakin.';
    if (input.othersReply === 'media_no_caption') return 'Pengirim diminta menjelaskan berkasnya secara singkat.';
    if (input.othersReply === 'unclear') {
      return 'Pengirim ditanya apa kebutuhannya (bawaan paling banyak dua kali, unclear_follow_up.max_asks), lalu percakapan diteruskan ke General PIC.';
    }
    if (input.configuredAutoReply) return 'Balasan otomatis kategori ini menyala.';
    if (input.category !== 'OTHERS') return 'Balasan otomatis kategori ini dimatikan.';
    if (input.blanketAck) return 'Membalas karena sakelar "balasan singkat Lain-lain" sedang menyala.';
    if (input.category === 'OTHERS' && input.signal.others_reason) {
      return `Alasan "${input.signal.others_reason}" tidak pernah dibalas. Pesan tetap diteruskan.`;
    }
    return 'OTHERS tidak membalas otomatis (dikunci), pesan tetap diteruskan.';
  }

  private fallbackLanguage(snapshot: RulePolicySnapshot): ReplyLanguage {
    return snapshot.response_policy.response_policy.reply_language.fallback;
  }
}
