import { describe, expect, it } from 'vitest';
import { recoveryStep, resumedIntake } from './reply-recovery';

const now = new Date('2026-12-11T10:00:00Z');
const step = (patch: Partial<Parameters<typeof recoveryStep>[0]> = {}, hours = 1) => recoveryStep({
  status: 'AI_ACTIVE', mode: undefined, others_reason: null, superseded: false, waiting: false, earlier_pending: false,
  pending_since: new Date(now.getTime() - hours * 3_600_000), now, ...patch,
});

describe('what becomes of a reply that never left', () => {
  it('sends it while it is fresh, hands it to a person after half a day, gives up after three', () => {
    expect([step({}, 1), step({}, 11.9), step({}, 12), step({}, 71), step({}, 72)]).toEqual(['resend', 'resend', 'hand_over', 'hand_over', 'give_up']);
  });
  it('drops what a person or a later answer has overtaken, and waits for a message in the queue', () => {
    expect([step({ superseded: true }), step({ status: 'CLOSED' }), step({ status: 'TAKEN_OVER' })]).toEqual(['drop', 'drop', 'drop']);
    expect(step({ mode: 'intake_ask', status: 'HANDED_OVER' })).toBe('drop');
    expect(step({ mode: 'intake_ask', status: 'INTAKE' })).toBe('resend');
    expect(step({ waiting: true })).toBe('wait');
  });
  it('never sends a PIC an old greeting', () => {
    expect([step({ others_reason: 'greeting' }, 1), step({ others_reason: 'greeting' }, 13), step({ others_reason: 'greeting', earlier_pending: true })]).toEqual(['resend', 'drop', 'drop']);
  });
  it('starts the questions again from when the customer can answer', () => {
    expect(resumedIntake({ started_at: '2026-12-11T01:00:00.000Z', updated_at: '2026-12-11T02:00:00.000Z' }, now))
      .toEqual({ started_at: '2026-12-11T09:00:00.000Z', updated_at: now.toISOString() });
  });
});
