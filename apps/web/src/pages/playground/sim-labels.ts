/**
 * Words for what the simulation reports. Free of React (sim-store.test.ts covers it). The server
 * sends codes; the dashboard says what they mean, in the operational voice of the inbox, always
 * as what *would* happen — nothing in the simulation is sent.
 */
import { handoverReasonLabel } from '../conversation-thread.ts';
import type { DeliveryStatus, SimEvent, SimResult } from './sim-store.ts';

type Tone = 'neutral' | 'advance' | 'commit' | 'sales' | 'amber' | 'emerald' | 'red';

/** The fixed line shown wherever the simulation could be mistaken for the real inbox. */
export const SIMULATION_NOTICE = 'Simulation — nothing is sent or stored on the server';

/** A step's outcome, as what would have happened. */
export function wouldLabel(status: DeliveryStatus | null | undefined, step: 'reply' | 'forward'): { label: string; tone: Tone } {
  switch (status) {
    case 'SENT': return step === 'reply' ? { label: 'Would send', tone: 'emerald' } : { label: 'Would forward', tone: 'emerald' };
    case 'WITHHELD': return { label: 'Withheld', tone: 'neutral' };
    case 'UNROUTED': return { label: 'No PIC to receive it', tone: 'red' };
    case 'FAILED': return { label: 'Failed', tone: 'red' };
    case 'PENDING': return { label: 'Pending', tone: 'amber' };
    default: return { label: 'Not sent', tone: 'neutral' };
  }
}

/** What the conversation did with this message. */
export const MODE_LABEL: Record<SimResult['mode'], string> = {
  single_shot: 'Answered and forwarded',
  intake_ask: 'Collecting details',
  handover: 'Handed over to Sales',
  relay: 'Relayed to the PIC',
  redirect: 'After the PIC contact',
  taken_over: 'Held by a person',
};

/** Why nothing was sent, where the plan gave a reason. */
const REASON_LABEL: Record<string, string> = {
  handed_over_relay: 'a PIC already has this matter',
  closed_follow_up_silent: 'the customer already has the PIC contact',
  closed_after_contact: 'the customer already has the PIC contact',
  quiet_follow_up: 'a new detail after the PIC contact, for the same PIC',
  closed_follow_up_unread: 'the AI could not read the message',
  quiet_complaint: 'a complaint or a warning after the PIC contact',
  quiet_unread: 'the AI could not read the message',
  takeover_unanswered: 'the take over ended before anyone answered',
  confidential_unrouted: 'this category is confidential and has no active PIC, so nobody was sent it',
  taken_over: 'the conversation is taken over',
  category_has_no_auto_reply: 'this category sends no auto-reply',
  others_reason_is_silent: 'this OTHERS reason is never answered',
  employee_privacy: 'an outsider is asking about a named employee',
  employee_inquiry_template: 'the approved wording without a PIC number, because an outsider is asking about a named employee',
  misconduct_report_reply: 'a personal reply written by the AI, without a PIC number, because this is a misconduct report',
  misconduct_report_template: 'the approved misconduct report reply, because the AI reply did not pass the checks',
  exact_template: 'the approved reply, sent as written',
  others_reason_not_forwarded: 'forwarding is switched off for this kind of message',
  no_active_pic: 'no active PIC with an email address',
  others_unclear: 'the customer is asked what they need',
  others_unclear_handover: 'the clarifying questions ran out, so a person takes over',
  unclear_escalated: 'forwarded after the clarifying questions went unanswered',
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
        ? `would forward to ${event.pic_name ?? 'the PIC'}${event.pic_email ? ` (${event.pic_email})` : ''} by email`
        : 'no PIC could receive it';
      return `Intake handed over${why ? ` because ${why}` : ''}: ${to}`;
    }
    case 'intake_not_forwarded': return 'The intake named no product, so nothing is forwarded to Sales';
    case 'handover_skipped': return 'Intake not handed over: the conversation is taken over';
    case 'closed':
      if (event.reason === 'relay_window') return 'Closed by the sweeper: nobody wrote for the relay window';
      if (event.reason === 'quiet_window') return 'Closed by the sweeper: the quiet window after the PIC contact ended';
      if (event.reason === 'takeover_window') return 'Closed by the sweeper: no staff message for the take-over window';
      if (event.reason === 'nothing_classified') return 'Closed by the sweeper: nothing in it was classified';
      return 'Session closed from the playground';
    case 'moved_out': return 'The customer changed the subject: the message moved to a new conversation';
    case 'moved_in': return 'New conversation: the customer changed the subject';
    case 'taken_over': return `Taken over by ${event.by ?? 'an admin'}`;
    case 'unanswered_forwarded': return event.status === 'SENT'
      ? `Unanswered messages: would forward to ${event.pic_name ?? 'the PIC'}${event.pic_email ? ` (${event.pic_email})` : ''} by email`
      : 'Unanswered messages: no PIC could receive them';
    default: return 'Conversation updated';
  }
}
