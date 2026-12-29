/**
 * Words for what the simulation reports. Free of React (sim-store.test.ts covers it). The server
 * sends codes; the dashboard says what they mean, in the operational voice of the inbox, always
 * as what *would* happen — nothing in the simulation is sent.
 */
import { handoverReasonLabel } from '../conversation-thread.ts';
import type { DeliveryStatus, SimEvent, SimResult } from './sim-store.ts';
import { t } from '../../i18n/t.ts';

type Tone = 'neutral' | 'advance' | 'commit' | 'sales' | 'amber' | 'emerald' | 'red';

/** The fixed line shown wherever the simulation could be mistaken for the real inbox. */
export const SIMULATION_NOTICE = t('Simulation, nothing is sent or stored on the server');

/** A step's outcome, as what would have happened. */
export function wouldLabel(status: DeliveryStatus | null | undefined, step: 'reply' | 'forward'): { label: string; tone: Tone } {
  switch (status) {
    case 'SENT': return step === 'reply' ? { label: t('Would send'), tone: 'emerald' } : { label: t('Would forward'), tone: 'emerald' };
    case 'WITHHELD': return { label: t('Withheld'), tone: 'neutral' };
    case 'UNROUTED': return { label: t('No PIC to receive it'), tone: 'red' };
    case 'FAILED': return { label: t('Failed'), tone: 'red' };
    case 'PENDING': return { label: t('Pending'), tone: 'amber' };
    default: return { label: t('Not sent'), tone: 'neutral' };
  }
}

/** What the conversation did with this message. */
export const MODE_LABEL: Record<SimResult['mode'], string> = {
  single_shot: t('Answered and forwarded'),
  intake_ask: t('Collecting details'),
  handover: t('Handed over to Sales'),
  relay: t('Relayed to the PIC'),
  redirect: t('After the PIC contact'),
  taken_over: t('Held by a person'),
};

/** Why nothing was sent, where the plan gave a reason. */
const REASON_LABEL: Record<string, string> = {
  handed_over_relay: t('a PIC already has this matter'),
  closed_follow_up_silent: t('the customer already has the PIC contact'),
  closed_after_contact: t('the customer already has the PIC contact'),
  follow_up_nothing_new: t('a thank-you, a greeting or spam: nothing new for the PIC'),
  quiet_follow_up: t('a new detail after the PIC contact, for the same PIC'),
  closed_follow_up_unread: t('the AI could not read the message'),
  closed_follow_up_acknowledged: t('already acknowledged a moment ago'),
  closed_follow_up_limit: t('the AI already answered twice after the PIC got it'),
  chase_already_forwarded: t('the PIC was already told they are waiting'),
  greeted_enough: t('already greeted twice'),
  quiet_complaint: t('a complaint or a warning after the PIC contact'),
  quiet_unread: t('the AI could not read the message'),
  takeover_unanswered: t('the take over ended before anyone answered'),
  confidential_unrouted: t('this category is confidential and has no active PIC, so nobody was sent it'),
  taken_over: t('the conversation is taken over'),
  category_has_no_auto_reply: t('this category sends no auto-reply'),
  others_reason_is_silent: t('this OTHERS reason is never answered'),
  employee_privacy: t('an outsider is asking about a named employee'),
  employee_inquiry_template: t('the approved wording without a PIC number, because an outsider is asking about a named employee'),
  misconduct_report_reply: t('a personal reply written by the AI, without a PIC number, because this is a misconduct report'),
  misconduct_report_template: t('the approved misconduct report reply, because the AI reply did not pass the checks'),
  exact_template: t('the approved reply, sent as written'),
  others_reason_not_forwarded: t('forwarding is switched off for this kind of message'),
  no_active_pic: t('no active PIC with an email address'),
  others_unclear: t('the customer is asked what they need'),
  others_unclear_handover: t('the clarifying questions ran out, so a person takes over'),
  unclear_escalated: t('forwarded after the clarifying questions went unanswered'),
};

export function reasonLabel(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return REASON_LABEL[reason] ?? reason.replace(/_/g, ' ');
}

/** One line for a thread event. */
export function eventLabel(event: SimEvent): string {
  switch (event.code) {
    case 'intake_handed_over': {
      const why = handoverReasonLabel(event.reason);
      const to = event.status === 'SENT'
        ? t('would forward to {0}{1} by email', event.pic_name ?? t('the PIC'), event.pic_email ? ` (${event.pic_email})` : '')
        : t('no PIC could receive it');
      return t('Intake handed over{0}: {1}', why ? t(' because {0}', why) : '', to);
    }
    case 'intake_not_forwarded': return t('The intake named no product, so nothing is forwarded to Sales');
    case 'handover_skipped': return t('Intake not handed over: the conversation is taken over');
    case 'closed':
      if (event.reason === 'relay_window') return t('Closed by the sweeper: nobody wrote for the relay window');
      if (event.reason === 'quiet_window') return t('Closed by the sweeper: the quiet window after the PIC contact ended');
      if (event.reason === 'takeover_window') return t('Closed by the sweeper: no staff message for the take-over window');
      if (event.reason === 'nothing_classified') return t('Closed by the sweeper: nothing in it was classified');
      return t('Session closed from the playground');
    case 'moved_out': return t('The customer changed the subject: the message moved to a new conversation');
    case 'moved_in': return t('New conversation: the customer changed the subject');
    case 'taken_over': return t('Taken over by {0}', event.by ?? t('an admin'));
    case 'unanswered_forwarded': return event.status === 'SENT'
      ? t('Unanswered messages: would forward to {0}{1} by email', event.pic_name ?? t('the PIC'), event.pic_email ? ` (${event.pic_email})` : '')
      : t('Unanswered messages: no PIC could receive them');
    default: return t('Conversation updated');
  }
}
