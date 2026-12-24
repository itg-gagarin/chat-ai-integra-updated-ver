import { describe, expect, it, vi } from 'vitest';
import {
  alertThresholds, evaluateAlerts, planAlerts, stuckJobs,
  type AlertMeasurements, type AlertState,
} from './alert-rules';
import { ALERT_RECIPIENTS_KEY, AlertRecipientsService } from './alert-recipients.service';
import { ALERT_STATE_KEY, AlertsService } from './alerts.service';

const quiet: AlertMeasurements = { llm_errors: 0, failed_jobs: 0, stuck_jobs: 0, forward_failed: 0, reply_streak: 0, replies_unsent: 0, tokens_today: 0 };
const limits = alertThresholds({});
const firingIds = (measured: Partial<AlertMeasurements>, thresholds = limits) =>
  evaluateAlerts({ ...quiet, ...measured }, thresholds).filter((evaluation) => evaluation.firing).map((evaluation) => evaluation.id);

describe('alert rules', () => {
  it('has the defaults of the plan', () => {
    expect(limits).toMatchObject({
      llm_errors: { count: 5, window_minutes: 15 }, failed_jobs: { count: 3, window_minutes: 15 },
      queue_stuck_minutes: 10, forward_failed: { count: 3, window_minutes: 60 },
      daily_token_limit: null, cooldown_minutes: 60,
    });
  });

  it('reads thresholds from the environment, ignoring nonsense', () => {
    const custom = alertThresholds({ ALERT_LLM_ERRORS: '2', ALERT_FORWARD_FAILED_WINDOW_MINUTES: '30', ALERT_DAILY_TOKEN_LIMIT: '1000000', ALERT_COOLDOWN_MINUTES: 'soon' });
    expect(custom.llm_errors.count).toBe(2);
    expect(custom.forward_failed.window_minutes).toBe(30);
    expect(custom.daily_token_limit).toBe(1_000_000);
    expect(custom.cooldown_minutes).toBe(60);
  });

  it('fires each rule at its threshold and not below it', () => {
    expect(firingIds({ llm_errors: 4 })).toEqual([]);
    expect(firingIds({ llm_errors: 5 })).toEqual(['llm_errors']);
    expect(firingIds({ failed_jobs: 2 })).toEqual([]);
    expect(firingIds({ failed_jobs: 3 })).toEqual(['failed_jobs']);
    expect(firingIds({ stuck_jobs: 1 })).toEqual(['queue_stuck']);
    expect(firingIds({ forward_failed: 2 })).toEqual([]);
    expect(firingIds({ forward_failed: 3 })).toEqual(['forward_failed']);
    expect(firingIds({ reply_streak: 2 })).toEqual([]);
    expect(firingIds({ reply_streak: 3 })).toEqual(['reply_failed']);
    expect(firingIds({ replies_unsent: 1 })).toEqual(['reply_failed']);
  });

  it('leaves the token rule off until a limit is set, then fires only above it', () => {
    expect(firingIds({ tokens_today: 10_000_000 })).toEqual([]);
    const withLimit = alertThresholds({ ALERT_DAILY_TOKEN_LIMIT: '1000' });
    expect(firingIds({ tokens_today: 1000 }, withLimit)).toEqual([]);
    expect(firingIds({ tokens_today: 1001 }, withLimit)).toEqual(['daily_tokens']);
  });

  it('skips a rule that could not be measured', () => {
    expect(evaluateAlerts({ ...quiet, failed_jobs: null, stuck_jobs: null }, limits).map((evaluation) => evaluation.id))
      .toEqual(['llm_errors', 'forward_failed', 'reply_failed']);
  });

  it('counts a job as stuck only once it is past due by more than the threshold', () => {
    const now = Date.parse('2026-10-29T10:00:00Z');
    const minutes = (value: number) => value * 60_000;
    expect(stuckJobs([
      { timestamp: now - minutes(11), delay: 0 },                    // stuck
      { timestamp: now - minutes(11), delay: minutes(2) },           // due 9 minutes ago
      { timestamp: now - 5_000, delay: 25_000 },                     // still in its debounce
      { timestamp: now - minutes(30), processedOn: now - minutes(1) }, // retried a minute ago
    ], now, minutes(10))).toBe(1);
  });

  describe('cooldown and recovery', () => {
    const at = (minute: number) => new Date(Date.parse('2026-10-29T10:00:00Z') + minute * 60_000);
    const errors = (count: number) => evaluateAlerts({ ...quiet, llm_errors: count }, limits).filter((evaluation) => evaluation.id === 'llm_errors');

    it('notifies once, stays quiet inside the cooldown, reminds after it', () => {
      let state: AlertState = {};
      const first = planAlerts(state, errors(6), at(0), 60);
      expect(first.notices.map((notice) => notice.kind)).toEqual(['triggered']);
      state = first.state;

      const inside = planAlerts(state, errors(7), at(30), 60);
      expect(inside.notices).toEqual([]);
      state = inside.state;

      const after = planAlerts(state, errors(7), at(60), 60);
      expect(after.notices.map((notice) => notice.kind)).toEqual(['triggered']);
      expect(after.state.llm_errors?.since).toBe(at(0).toISOString());
    });

    it('sends one "recovered" when a notified alarm clears, and nothing while it stays clear', () => {
      const fired = planAlerts({}, errors(6), at(0), 60).state;
      const cleared = planAlerts(fired, errors(0), at(5), 60);
      expect(cleared.notices.map((notice) => notice.kind)).toEqual(['recovered']);
      expect(planAlerts(cleared.state, errors(0), at(10), 60).notices).toEqual([]);
    });

    it('holds a new incident inside the cooldown, and then says nothing about recovering from it', () => {
      const fired = planAlerts({}, errors(6), at(0), 60).state;
      const cleared = planAlerts(fired, errors(0), at(5), 60).state;
      const again = planAlerts(cleared, errors(6), at(10), 60);
      expect(again.notices).toEqual([]);
      expect(planAlerts(again.state, errors(0), at(15), 60).notices).toEqual([]);
    });
  });
});

describe('AlertsService', () => {
  /**
   * A database that answers the rule queries with the given counts and keeps app_settings in
   * memory, and a mailer that records instead of sending: nothing here reaches a real mailbox.
   * The recipients are the Settings list (`alert_recipients`), read through AlertRecipientsService.
   */
  function harness(
    counts: { llm_errors?: number; forward_failed?: number; tokens?: number } = {}, queue?: unknown,
    recipients: string[] = ['ops@integra.test', 'cto@integra.test'],
  ) {
    const settings = new Map<string, unknown>([[ALERT_RECIPIENTS_KEY, { recipients }]]);
    const query = vi.fn(async (sql: string, values: unknown[] = []) => {
      if (sql.includes('FROM llm_calls') && sql.includes("status = 'error'")) return { rows: [{ total: counts.llm_errors ?? 0 }] };
      if (sql.includes('FROM delivery_attempts') || sql.includes('pending_turn')) return { rows: [{ total: 0 }] };
      if (sql.includes('FROM message_categorizations')) return { rows: [{ total: counts.forward_failed ?? 0 }] };
      if (sql.includes('FROM llm_calls')) return { rows: [{ total: String(counts.tokens ?? 0) }] };
      if (sql.includes('FROM app_settings s')) return { rows: settings.has(values[0] as string) ? [{ value: settings.get(values[0] as string), updated_at: new Date(), email: null }] : [] };
      if (sql.startsWith('SELECT value FROM app_settings')) return { rows: settings.has(values[0] as string) ? [{ value: settings.get(values[0] as string) }] : [] };
      if (sql.includes('INSERT INTO app_settings')) { settings.set(values[0] as string, JSON.parse(values[1] as string)); return { rows: [] }; }
      throw new Error(`unexpected query: ${sql}`);
    });
    const mailer = { send: vi.fn().mockResolvedValue({ message_id: 'x', response_code: 250 }), messageIdDomain: vi.fn().mockResolvedValue('integra.test') };
    const database = { query } as never;
    const service = new AlertsService(database, queue as never, mailer as never, new AlertRecipientsService(database));
    return { service, mailer, settings };
  }
  const enabled = { ALERTS_ENABLED: 'true' };

  it('emails every recipient when enabled, once per cooldown, then "recovered"', async () => {
    const { service, mailer, settings } = harness({ llm_errors: 9 });
    const first = await service.check(new Date('2026-10-29T10:00:00Z'), enabled);
    expect(first).toMatchObject({ firing: ['llm_errors'], notices: [{ id: 'llm_errors', kind: 'triggered' }], emailed: 1 });
    expect(mailer.send).toHaveBeenCalledTimes(2);
    expect(mailer.send.mock.calls.map(([mail]) => mail.to)).toEqual(['ops@integra.test', 'cto@integra.test']);
    expect(mailer.send.mock.calls[0]![0].subject).toContain('Alert: Model calls are failing');
    expect(settings.get(ALERT_STATE_KEY)).toMatchObject({ llm_errors: { firing: true, notified: true } });

    await service.check(new Date('2026-10-29T10:05:00Z'), enabled);
    expect(mailer.send).toHaveBeenCalledTimes(2);

    const recovered = harness({ llm_errors: 0 });
    recovered.settings.set(ALERT_STATE_KEY, settings.get(ALERT_STATE_KEY));
    const result = await recovered.service.check(new Date('2026-10-29T10:10:00Z'), enabled);
    expect(result.notices).toEqual([{ id: 'llm_errors', kind: 'recovered' }]);
    expect(recovered.mailer.send.mock.calls[0]![0].subject).toContain('Recovered: Model calls are failing');
  });

  it('only logs when ALERTS_ENABLED is not true', async () => {
    const { service, mailer } = harness({ llm_errors: 9, forward_failed: 4 });
    const result = await service.check(new Date('2026-10-29T10:00:00Z'), {});
    expect(result.firing).toEqual(['llm_errors', 'forward_failed']);
    expect(result.emailed).toBe(0);
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('emails the list saved in Settings, and a changed list from the next read on', async () => {
    const { service, mailer, settings } = harness({ llm_errors: 9, forward_failed: 4 }, undefined, ['saved@integra.test']);
    await service.check(new Date('2026-10-29T10:00:00Z'), enabled);
    expect(mailer.send.mock.calls.map(([mail]) => mail.to)).toEqual(['saved@integra.test', 'saved@integra.test']);

    settings.set(ALERT_RECIPIENTS_KEY, { recipients: ['changed@integra.test'] });
    mailer.send.mockClear();
    // Past the cooldown, so both alarms remind; past the one-minute read cache, so the new list is used.
    await service.check(new Date('2026-10-29T11:05:00Z'), enabled);
    expect(mailer.send.mock.calls.map(([mail]) => mail.to)).toEqual(['changed@integra.test', 'changed@integra.test']);
  });

  it('with an empty list sends nothing, and warns alert_no_recipients once per cooldown', async () => {
    const { service, mailer, settings } = harness({ llm_errors: 9 }, undefined, []);
    const warn = vi.spyOn((service as unknown as { logger: { warn: (message: string) => void } }).logger, 'warn').mockImplementation(() => undefined);
    const warnings = () => warn.mock.calls.filter(([line]) => JSON.parse(line).event === 'alert_no_recipients').length;

    expect((await service.check(new Date('2026-10-29T10:00:00Z'), enabled)).emailed).toBe(0);
    expect(warnings()).toBe(1);
    expect(settings.get(ALERT_STATE_KEY)).toMatchObject({ no_recipients_logged_at: '2026-10-29T10:00:00.000Z' });

    // A second alarm inside the cooldown: still nobody to tell, and no second warning.
    const other = harness({ llm_errors: 9, forward_failed: 4 }, undefined, []);
    other.settings.set(ALERT_STATE_KEY, settings.get(ALERT_STATE_KEY));
    const otherWarn = vi.spyOn((other.service as unknown as { logger: { warn: (message: string) => void } }).logger, 'warn').mockImplementation(() => undefined);
    await other.service.check(new Date('2026-10-29T10:30:00Z'), enabled);
    expect(otherWarn.mock.calls.filter(([line]) => JSON.parse(line).event === 'alert_no_recipients')).toHaveLength(0);

    // After the cooldown the reminder comes with another warning.
    await service.check(new Date('2026-10-29T11:00:00Z'), enabled);
    expect(warnings()).toBe(2);
    expect(mailer.send).not.toHaveBeenCalled();
    expect(other.mailer.send).not.toHaveBeenCalled();
  });

  it('does not warn about an empty list while alerts are off', async () => {
    const { service } = harness({ llm_errors: 9 }, undefined, []);
    const warn = vi.spyOn((service as unknown as { logger: { warn: (message: string) => void } }).logger, 'warn').mockImplementation(() => undefined);
    await service.check(new Date(), {});
    expect(warn).not.toHaveBeenCalled();
  });

  it('survives a mailer failure and carries on', async () => {
    const { service, mailer } = harness({ llm_errors: 9, forward_failed: 5 });
    mailer.send.mockRejectedValue(new Error('SMTP 535'));
    const result = await service.check(new Date(), enabled);
    expect(result).toMatchObject({ emailed: 0, notices: [{ id: 'llm_errors' }, { id: 'forward_failed' }] });
  });

  it('counts permanently failed and stuck inbound jobs from the queue', async () => {
    const now = new Date('2026-10-29T10:00:00Z');
    const recent = now.getTime() - 60_000;
    const queue = {
      getFailed: vi.fn().mockResolvedValue([
        { name: 'process-incoming', finishedOn: recent }, { name: 'process-incoming', finishedOn: recent },
        { name: 'process-incoming', finishedOn: recent }, { name: 'process-incoming', finishedOn: now.getTime() - 3_600_000 },
      ]),
      getJobs: vi.fn().mockResolvedValue([{ timestamp: now.getTime() - 20 * 60_000, opts: { delay: 25_000 } }]),
    };
    const { service } = harness({}, queue);
    const result = await service.check(now, {});
    expect(result.firing).toEqual(['failed_jobs', 'queue_stuck']);
  });

  it('skips the queue rules when Redis does not answer', async () => {
    const queue = { getFailed: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')), getJobs: vi.fn().mockResolvedValue([]) };
    const { service } = harness({}, queue);
    const result = await service.check(new Date(), {});
    expect(result.firing).toEqual([]);
  });

  it('checks the token total only when a daily limit is set', async () => {
    const { service } = harness({ tokens: 5000 });
    expect((await service.check(new Date(), {})).firing).toEqual([]);
    expect((await service.check(new Date(), { ALERT_DAILY_TOKEN_LIMIT: '4000' })).firing).toEqual(['daily_tokens']);
  });
});
