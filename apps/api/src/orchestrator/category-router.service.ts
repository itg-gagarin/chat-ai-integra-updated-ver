import { Injectable, Optional } from '@nestjs/common';
import {
  OTHERS_DECLINE_MIN_CONFIDENCE,
  OTHERS_REPLY_REASONS,
  type MessageCategory,
  type MessageFlag,
  type OthersReason,
} from '@integra/shared';
import { PROJECT_DESK } from '../email/email-rules';
import { returnsToDesk, type CarriedContext } from '../channels/carried-context';
import { PicRegistryService, type PicContactRecord } from '../pic/pic-registry.service';
import { RuleRegistryService } from '../rules/rule-registry.service';
import {
  DEFAULT_OTHERS_FORWARDS, DEFAULT_UNCLEAR_FOLLOW_UP, MAX_UNCLEAR_ASKS, UNCLEAR_REPLY_MODES, type ReplyMode, type UnclearReplyMode,
} from '../rules/rule-policy.schema';
import { ProductRouterService, type ProductConfidence, type ProductFallbackReason, type ProductGroup } from '../rules/product-router.service';
import {
  AUDIT_CATEGORY, categoryForFlags, misconductDeskFor, reportsMisconduct, type DeskFallbackReason, type MisconductDesk,
} from './misconduct-report';

export type SpecialAction = 'MANUAL_REVIEW';

/** What the classifier detected about the product, when it detected anything. */
export interface ProductSignal {
  product_category?: string | null;
  product_confidence?: ProductConfidence;
}

/** Everything outside the category that can change whether the sender hears anything back. */
export interface ReplySignal {
  /** Set only for OTHERS. Decides which of the six piles this is, and so whether it is answered. */
  others_reason?: OthersReason | null;
  /** How sure the classifier was. A decline needs `high`; nothing else does. */
  confidence?: 'high' | 'medium' | 'low';
  flags?: MessageFlag[];
  /** The rest decide whether an OTHERS message may be kept from the PIC; see `othersForwardWithheld`. */
  is_complaint?: boolean;
  has_attachment?: boolean;
  /** The business category the classifier guessed before low confidence filed it as OTHERS. */
  low_confidence_guess?: MessageCategory | null;
  /** Classification itself failed: the provider was unreachable or answered nonsense. */
  classification_failed?: boolean;
}

/** Why the sender was told nothing, when a category that normally replies stayed silent. */
export type ReplySuppression = 'others_reason_is_silent';

/**
 * The warning label that changes what the reply may say. An outsider asking about a named
 * employee (a debt collector, a bank, a lawyer) is answered, but only with the category's approved
 * wording sent as written, never a generated text, and never with a PIC number. The approved HR
 * text acknowledges and promises nothing, so it confirms nothing about the person. HR still
 * receives the forward. Until 2026-12-11 this label silenced the reply outright.
 */
export const PRIVACY_FLAG: MessageFlag = 'employee_inquiry';

/**
 * Which of the two reply-changing labels a message is answered under. A report of misconduct
 * beats a question about an employee: a message carrying both is a report, so it gets the generated
 * report reply and the confidential desk rather than the HR template (see misconduct-report.ts).
 */
export function replyFlag(flags?: readonly string[] | null): 'misconduct_report' | 'employee_inquiry' | null {
  if (reportsMisconduct(flags)) return 'misconduct_report';
  return (flags ?? []).includes(PRIVACY_FLAG) ? 'employee_inquiry' : null;
}

export interface CategoryRoute {
  category: MessageCategory;
  pic: PicContactRecord | null;
  auto_reply: boolean;
  /** The PIC's name and number go inside the auto-reply text; there is no separate contact message. */
  include_pic_contact: boolean;
  forward: boolean;
  /**
   * Kept from the PIC on purpose: an OTHERS reason switched off in `others_forwards`, or a
   * category whose forwarding is switched off. Recorded as WITHHELD and resendable by hand.
   */
  forward_withheld?: boolean;
  special_action: SpecialAction | null;
  /** ai: the model words the reply. exact: the approved text goes out as written. */
  reply_mode: ReplyMode;
  /** The desk the message was finally delivered to. Equals the category unless a product narrowed it. */
  routing_key: string;
  /** The product group that decided the desk, or null when the general path was taken. */
  product_group: ProductGroup | null;
  /** Null only when a product desk was actually used; otherwise why it was not. */
  product_fallback_reason: ProductFallbackReason | null;
  /** Set when a reply would normally have been sent and deliberately was not. */
  reply_suppression: ReplySuppression | null;
  /** The reply must be the approved template, sent as written, because of `PRIVACY_FLAG`. */
  privacy_reply: boolean;
  /**
   * A report of misconduct by an employee: the reply is written by the model for this sender,
   * checked, and has no PIC contact (misconduct-report.ts). Beats `privacy_reply`.
   */
  misconduct_reply: boolean;
  /**
   * Set when nobody active staffs the desk reports go to. An HR_MISCONDUCT report then goes to the
   * ordinary HR desk; an Internal Audit one goes to nobody (`pic` is null) and raises an alert.
   * `routing_key` names the desk of record either way, which the conversation keeps.
   */
  desk_fallback_reason: DeskFallbackReason | null;
  /**
   * For OTHERS: which stock reply to send, if any. The two that exist are sent verbatim rather
   * than generated, so this names the template rather than describing what to write.
   */
  others_reply: OthersReason | null;
}

interface RoutingDocument {
  routing?: {
    rules?: Array<{
      category?: string;
      auto_reply?: boolean;
      include_pic_contact?: boolean;
      forward?: { enabled?: boolean; pic_category?: string };
      special_action?: SpecialAction | null;
      reply_mode?: string;
    }>;
    others_replies?: Partial<Record<OthersReason, boolean>>;
    others_forwards?: Partial<Record<OthersReason, boolean>>;
    salutation_reply?: boolean;
    unclear_follow_up?: { max_asks?: number; reply_mode?: string };
  };
}

/**
 * Which OTHERS reasons are answered when the policy says nothing. The schema refuses to let spam,
 * greetings or administrative traffic be switched on at all, so this is the shipped shape of the
 * exception rather than a suggestion. `unclear` is switchable but ships off: it is the catch-all,
 * so it is the one whose cost has to be watched before it is trusted.
 */
const DEFAULT_OTHERS_REPLIES: Record<OthersReason, boolean> = {
  out_of_scope: true, media_no_caption: true, spam: false, greeting: false, admin: false, unclear: false,
};

const CONFIDENCE_RANK = { low: 0, medium: 1, high: 2 } as const;

interface FallbackDocument {
  fallback?: { others_auto_ack?: boolean };
}

type CategoryBehaviour = Pick<CategoryRoute, 'auto_reply' | 'include_pic_contact' | 'forward' | 'special_action'>;

/** The action matrix of REBUILD-PLAN §2.3, as compiled into rule/routing.yaml. */
const DEFAULT_MATRIX: Readonly<Record<string, CategoryBehaviour>> = {
  SALES: { auto_reply: true, include_pic_contact: true, forward: true, special_action: null },
  HR: { auto_reply: true, include_pic_contact: true, forward: true, special_action: null },
  SUPPLIER: { auto_reply: true, include_pic_contact: true, forward: true, special_action: null },
  JOB: { auto_reply: true, include_pic_contact: true, forward: true, special_action: null },
  EXIM: { auto_reply: true, include_pic_contact: true, forward: true, special_action: null },
  OTHERS: { auto_reply: false, include_pic_contact: false, forward: true, special_action: null },
};

/**
 * A category the live policy does not have: one added in the dashboard and rolled back while a
 * conversation was still in it. Silent, and still delivered to its own team.
 */
const UNLISTED_CATEGORY: CategoryBehaviour = { auto_reply: false, include_pic_contact: false, forward: true, special_action: null };

const defaultsFor = (category: MessageCategory): CategoryBehaviour => DEFAULT_MATRIX[category] ?? UNLISTED_CATEGORY;

@Injectable()
export class CategoryRouterService {
  constructor(
    private readonly picRegistry: PicRegistryService,
    private readonly rules: RuleRegistryService,
    @Optional() private readonly products?: ProductRouterService,
  ) {}

  /** The same route, at the project desk (email). Nobody on it: the Sales PIC already found keeps it. */
  async projectDesk(route: CategoryRoute): Promise<CategoryRoute> {
    return {
      ...route, routing_key: PROJECT_DESK, product_group: null, pic: await this.picRegistry.resolveByKey(PROJECT_DESK) ?? route.pic,
    };
  }

  /**
   * Turns a category — and, for SALES only, a detected product — into the concrete plan for one
   * message: which desk receives it, which PIC on that desk, whether an auto-reply is due, and
   * whether that reply carries the PIC's contact details.
   *
   * There is no CV gate. FR-05 was withdrawn on 2026-09-02: every JOB message is forwarded, with
   * or without an attachment. `has_cv` still travels to Recruitment as information.
   *
   * The PIC is resolved whenever it is needed — for the forward, or for the contact line in the
   * reply — so a category that replies still has a contact even if forwarding is off.
   *
   * Product narrowing changes exactly one thing: which desk `picRegistry` is asked about. The
   * auto-reply matrix, the forward guarantee and the contact-line rule are read from the category
   * as they always were, so a product group cannot alter what happens to a message, only who
   * receives it. If the narrowed desk turns out to be unstaffed, the message falls back to the
   * general Sales desk rather than going nowhere.
   */
  async route(requested: MessageCategory, product?: ProductSignal, reply?: ReplySignal): Promise<CategoryRoute> {
    // A report of misconduct has a category of its own whatever the model called it. The classifier already files it
    // so; this holds for every other caller too, so no path can deliver a report to the
    // department of the person it is about.
    const desk = this.reportDesk(requested);
    const category = categoryForFlags(requested, reply?.flags, desk);
    const misconduct = reportsMisconduct(reply?.flags);
    const configured = this.fromRules(category) ?? defaultsFor(category);
    const othersReply = category === 'OTHERS' ? this.othersReply(reply) : null;
    // An outsider asking about a named employee still hears back, but only the approved wording
    // and never a PIC number (see PRIVACY_FLAG). HR still receives the message. A report of
    // misconduct beats it (replyFlag).
    const flag = replyFlag(reply?.flags);
    const privacy = flag === 'employee_inquiry';
    // Silent is silent whether or not the blanket acknowledgement is on: it never reaches spam, a
    // greeting or an OTP, so those are still named for what they are.
    const suppression: ReplySuppression | null =
      category === 'OTHERS' && !othersReply && !(this.othersAutoAck() && this.repliable(reply?.others_reason)) ? 'others_reason_is_silent' : null;

    // `others_auto_ack` predates the six reasons and used to acknowledge every OTHERS message.
    // Left as it was, it would answer spam — which the schema refuses to allow through
    // `others_replies`, so the same rule would have been locked at one door and open at another.
    // It now only reaches the reasons that may be answered at all.
    const blanketAck = category === 'OTHERS' && this.othersAutoAck() && this.repliable(reply?.others_reason);
    // Someone who reports misconduct is always answered, even with that category's auto-reply switched off.
    const autoReply = configured.auto_reply || misconduct || Boolean(othersReply) || blanketAck;
    // No contact line for a privacy reply or a report, but the message is still forwarded, so the
    // PIC still has to be resolved.
    const includePicContact = privacy || misconduct ? false : configured.include_pic_contact;
    // A report is always forwarded, whatever the category's own switch says.
    const withheld = category === 'OTHERS'
      ? configured.forward && this.othersForwardWithheld(reply)
      : !configured.forward && !misconduct && !this.needsPerson(reply);
    const forward = !withheld;
    const needsPic = forward || (autoReply && includePicContact);

    // `product_fallback_reason` is null ONLY when a product desk was actually used, so every
    // other outcome — including "this was never a SALES message" — names itself.
    const base = {
      ...configured, category,
      forward,
      forward_withheld: withheld,
      reply_mode: this.replyMode(category),
      include_pic_contact: includePicContact,
      routing_key: this.picCategory(category) as string,
      product_group: null as ProductGroup | null,
      product_fallback_reason: (category === 'SALES' ? null : 'not_sales') as ProductFallbackReason | null,
      reply_suppression: suppression,
      privacy_reply: privacy && autoReply && !othersReply,
      misconduct_reply: misconduct && autoReply,
      desk_fallback_reason: null as DeskFallbackReason | null,
      others_reply: othersReply,
    };
    if (misconduct) return this.misconductDesk(base, desk, needsPic, autoReply);
    if (!needsPic) return { ...base, pic: null, auto_reply: autoReply };

    // Non-SALES resolves against its configured category desk, exactly as before.
    if (category !== 'SALES' || !this.products) {
      return { ...base, pic: await this.picRegistry.resolveChainByKey(base.routing_key).then((chain) => chain[0] ?? null), auto_reply: autoReply };
    }

    let resolution = this.products.resolve({
      category,
      product_category: product?.product_category ?? null,
      product_confidence: product?.product_confidence ?? 'unknown',
    });
    // A product group overrides the category's configured desk; without one, the category's own
    // mapping still decides, so an editor who repointed SALES in routing.yaml keeps that.
    let key = resolution.fallback_reason === null ? resolution.routing_key : base.routing_key;
    let pic = await this.picRegistry.resolveByKey(key);

    if (!pic && resolution.fallback_reason === null) {
      resolution = this.products.demoteUnstaffed(resolution);
      key = base.routing_key;
      pic = await this.picRegistry.resolveByKey(key);
    }

    return {
      ...base,
      routing_key: key,
      product_group: resolution.group,
      product_fallback_reason: resolution.fallback_reason,
      pic,
      auto_reply: autoReply,
    };
  }

  /**
   * A returning customer goes back to the PIC they dealt with last time (item 16), while that PIC
   * is still active on the same desk. The contact line and the forward both follow this route, so
   * the customer is never told one name and sent to another.
   */
  async returning(route: CategoryRoute, carried: CarriedContext | null | undefined): Promise<CategoryRoute> {
    if (!route.pic || !returnsToDesk(carried, { category: route.category, routing_key: route.routing_key, misconduct: route.misconduct_reply })) return route;
    const pic = await this.picRegistry.findById(carried!.pic_id!);
    if (!pic || !carried!.routing_key || pic.routing_key !== carried!.routing_key) return route;
    return { ...route, pic, routing_key: pic.routing_key };
  }

  /** The PIC a conversation is with, while they are still active. */
  async activePic(id: string | null | undefined): Promise<PicContactRecord | null> {
    return id ? this.picRegistry.findById(id) : null;
  }

  /** Where a report filed under this category goes under the live policy (misconductDeskFor). */
  reportDesk(category: MessageCategory): MisconductDesk {
    return misconductDeskFor(this.rules.getPolicy('CATEGORY_POLICY'), category);
  }

  /**
   * The PIC for a report: on the reports desk itself, then on its category's own desk. The forward
   * chain (pic-forwarding forwardDesks) widens the same way, so the PIC named here is the one the
   * forward tries first; past that an HR report may still reach the General PIC, an Internal Audit
   * one nobody. The desk of record never changes: the conversation keeps it for its follow-ups and
   * the email is marked by it.
   */
  private async misconductDesk(
    base: Omit<CategoryRoute, 'pic' | 'auto_reply'>, desk: MisconductDesk, needsPic: boolean, autoReply: boolean,
  ): Promise<CategoryRoute> {
    const route = { ...base, routing_key: desk.routing_key, auto_reply: autoReply };
    if (!needsPic) return { ...route, pic: null };
    const own = (await this.picRegistry.resolveChainByKey(desk.routing_key))[0] ?? null;
    if (own) return { ...route, pic: own };
    // Internal Audit's own desk whatever its messages are pointed at: that PIC could be in any department.
    const audit = desk.category === AUDIT_CATEGORY;
    const pic = (await this.picRegistry.resolveChainByKey(audit ? desk.category : this.picCategory(desk.category))).at(0) ?? null;
    return { ...route, pic, desk_fallback_reason: audit && pic ? null : 'no_active_pic_in_misconduct_desk' };
  }

  /**
   * Whether an OTHERS message stays on the dashboard instead of reaching the General PIC.
   *
   * The switch in `others_forwards` decides for the reason, but only for a message that is
   * genuinely one of those piles. Anything a person must see is forwarded whatever it says: a
   * warning label or a complaint, an attachment nobody has opened, a business enquiry the
   * classifier recognised but was unsure of, and every message classified during an outage —
   * those are not unclear, they were simply never read.
   */
  private othersForwardWithheld(reply?: ReplySignal): boolean {
    const reason = reply?.others_reason;
    if (!reason) return false;
    if (this.needsPerson(reply)) return false;
    if (reply.low_confidence_guess && reply.low_confidence_guess !== 'OTHERS') return false;
    const configured = this.rules.getPolicy<RoutingDocument>('EXECUTABLE')?.routing?.others_forwards?.[reason];
    return (configured ?? DEFAULT_OTHERS_FORWARDS[reason]) === false;
  }

  /** What a person must see whatever the switches say: a warning label, a complaint, a file, or a message nothing read. */
  private needsPerson(reply?: ReplySignal): boolean {
    return Boolean(reply?.classification_failed || reply?.has_attachment || reply?.is_complaint || reply?.flags?.length);
  }

  private replyMode(category: MessageCategory): ReplyMode {
    return this.rules.getPolicy<RoutingDocument>('EXECUTABLE')?.routing?.rules
      ?.find((entry) => entry.category === category)?.reply_mode === 'exact' ? 'exact' : 'ai';
  }

  /**
   * How an unclear message is followed up (2026-10-30): how many questions before the General PIC
   * has it, and who words them. Each key falls back to the shipped default on its own, so a policy
   * published before the block existed, or one carrying only half of it, behaves as shipped.
   */
  unclearFollowUp(): { max_asks: number; reply_mode: UnclearReplyMode } {
    const configured = this.rules.getPolicy<RoutingDocument>('EXECUTABLE')?.routing?.unclear_follow_up;
    const asks = Number(configured?.max_asks);
    return {
      max_asks: Number.isInteger(asks) && asks >= 1 && asks <= MAX_UNCLEAR_ASKS ? asks : DEFAULT_UNCLEAR_FOLLOW_UP.max_asks,
      reply_mode: UNCLEAR_REPLY_MODES.includes(configured?.reply_mode as UnclearReplyMode)
        ? configured!.reply_mode as UnclearReplyMode
        : DEFAULT_UNCLEAR_FOLLOW_UP.reply_mode,
    };
  }

  /**
   * Every PIC's name, active or not: a generated reply that names one of them is not sent. Empty
   * when the registry cannot be read, which only loses that one check.
   */
  async picNames(): Promise<string[]> {
    try {
      return (await this.picRegistry.list()).map((pic) => pic.name).filter((name) => typeof name === 'string' && name.trim().length >= 3);
    } catch {
      return [];
    }
  }

  /** Whether a bare salutation is answered. On unless the policy switches it off. */
  salutationReplyEnabled(): boolean {
    return this.rules.getPolicy<RoutingDocument>('EXECUTABLE')?.routing?.salutation_reply !== false;
  }

  /** FR-07 default: OTHERS is acknowledged only when the flag in fallback.yaml is switched on. */
  othersAutoAck(): boolean {
    return this.rules.getPolicy<FallbackDocument>('FALLBACK_POLICY')?.fallback?.others_auto_ack === true;
  }

  /**
   * Which stock reply an OTHERS message earns, or null for silence.
   *
   * Two gates, both of which have to open. The reason must be one of the two that may ever be
   * answered and the policy must still have it switched on; and a decline additionally needs
   * high confidence, because turning away a real customer costs a lead that never announces
   * itself. Everything else is forwarded without a word.
   */
  /** Whether a reason is one of the two that may ever carry a reply. */
  private repliable(reason?: OthersReason | null): boolean {
    return Boolean(reason) && OTHERS_REPLY_REASONS.includes(reason as (typeof OTHERS_REPLY_REASONS)[number]);
  }

  private othersReply(reply?: ReplySignal): OthersReason | null {
    const reason = reply?.others_reason ?? null;
    if (!reason || !OTHERS_REPLY_REASONS.includes(reason as (typeof OTHERS_REPLY_REASONS)[number])) return null;

    const configured = this.rules.getPolicy<RoutingDocument>('EXECUTABLE')?.routing?.others_replies;
    if ((configured?.[reason] ?? DEFAULT_OTHERS_REPLIES[reason]) !== true) return null;

    if (reason === 'out_of_scope') {
      const confidence = reply?.confidence ?? 'low';
      if (CONFIDENCE_RANK[confidence] < CONFIDENCE_RANK[OTHERS_DECLINE_MIN_CONFIDENCE]) return null;
    }
    return reason;
  }

  private fromRules(category: MessageCategory): CategoryBehaviour | null {
    const rule = this.rules.getPolicy<RoutingDocument>('EXECUTABLE')?.routing?.rules?.find((entry) => entry.category === category);
    if (!rule) return null;
    return {
      auto_reply: rule.auto_reply ?? defaultsFor(category).auto_reply,
      include_pic_contact: rule.include_pic_contact ?? defaultsFor(category).include_pic_contact,
      forward: rule.forward?.enabled ?? true,
      special_action: rule.special_action ?? null,
    };
  }

  private picCategory(category: MessageCategory): MessageCategory {
    const configured = this.rules.getPolicy<RoutingDocument>('EXECUTABLE')?.routing?.rules
      ?.find((entry) => entry.category === category)?.forward?.pic_category;
    return (configured as MessageCategory) ?? category;
  }
}
