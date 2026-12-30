import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CORRELATION_HEADER, createApiClient, jobCorrelationId, jobLogLine } from './api-client';
import { maintenancePath, maintenanceSchedule } from './maintenance';

/** Correlation ids on the worker side: sent on every API hop, and named in the job log lines. */
describe('worker API client', () => {
  const recordingFetch = () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetch = async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    return { calls, fetch };
  };

  it('sends the service token and the correlation id with every call', async () => {
    const { calls, fetch } = recordingFetch();
    const fetchJson = createApiClient({ baseUrl: 'http://api/api/v1', token: 'secret', fetch });
    assert.deepEqual(await fetchJson('/channels/internal/claim', { a: 1 }, 'corr-12345678'), { ok: true });
    assert.equal(calls[0]!.url, 'http://api/api/v1/channels/internal/claim');
    const headers = calls[0]!.init.headers as Record<string, string>;
    assert.equal(headers[CORRELATION_HEADER], 'corr-12345678');
    assert.equal(headers['x-service-token'], 'secret');
    assert.equal(calls[0]!.init.body, JSON.stringify({ a: 1 }));
  });

  it('throws with the status and body of a failed call', async () => {
    const fetchJson = createApiClient({
      baseUrl: 'http://api', token: 't',
      fetch: async () => new Response(JSON.stringify({ message: 'nope' }), { status: 503 }),
    });
    await assert.rejects(fetchJson('/x', {}, 'corr-12345678'), /API \/x failed \(503\): \{"message":"nope"\}/);
  });

  it('uses the correlation id an inbound job carries', () => {
    assert.equal(jobCorrelationId({ id: 'incoming-1', data: { correlation_id: 'from-webhook-1' } }), 'from-webhook-1');
  });

  it('mints one id per job that has none, and keeps it for that job', () => {
    const job = { id: 'repeat:intake-sweep:1', data: {} };
    const first = jobCorrelationId(job);
    assert.match(first, /^[0-9a-f-]{36}$/);
    assert.equal(jobCorrelationId(job), first);
    assert.notEqual(jobCorrelationId({ id: 'other', data: {} }), first);
  });

  it('writes job_completed and job_failed with the job\'s correlation id', () => {
    const job = { id: 'incoming-whatsapp-abc', data: { correlation_id: 'from-webhook-2' } };
    assert.deepEqual(JSON.parse(jobLogLine('job_completed', 'incoming', job)), {
      level: 'info', event: 'job_completed', queue: 'incoming', job_id: 'incoming-whatsapp-abc', correlation_id: 'from-webhook-2',
    });
    const failed = JSON.parse(jobLogLine('job_failed', 'incoming', job, new Error('API down')));
    assert.equal(failed.level, 'error');
    assert.equal(failed.correlation_id, 'from-webhook-2');
    assert.equal(failed.error, 'API down');
    assert.equal(JSON.parse(jobLogLine('job_failed', 'incoming', undefined, new Error('x'))).correlation_id, null);
  });
});

describe('maintenance queue', () => {
  it('routes each scheduled job to its API endpoint, the sweep by default', () => {
    assert.equal(maintenancePath('intake-sweep'), '/channels/internal/intake/sweep');
    assert.equal(maintenancePath('alert-check'), '/observability/internal/alerts/check');
    assert.equal(maintenancePath('llm-calls-retention'), '/observability/internal/llm-calls/purge');
    assert.equal(maintenancePath('monthly-review'), '/monthly-reviews/internal/check');
    assert.equal(maintenancePath('bulk-export-expiry'), '/bulk-exports/internal/expire');
    assert.equal(maintenancePath('email-fetch'), '/settings/email-channel/internal/sync');
    assert.equal(maintenancePath('enquiry-reminders'), '/reminders/internal/run');
    assert.equal(maintenancePath('contact-names'), '/channels/internal/names');
    assert.equal(maintenancePath('whatsapp-staff'), '/channels/internal/whatsapp-staff');
    assert.equal(maintenancePath('topic-sorting'), '/reporting/internal/topics');
    assert.equal(maintenancePath('others-recheck'), '/reporting/internal/others');
    assert.equal(maintenancePath('something-old'), '/channels/internal/intake/sweep');
  });

  it('schedules the alert check every 5 minutes unless configured, never under 30 seconds', () => {
    assert.equal(maintenanceSchedule({})['alert-check'], 300_000);
    assert.equal(maintenanceSchedule({ ALERT_CHECK_INTERVAL_MS: '60000' })['alert-check'], 60_000);
    assert.equal(maintenanceSchedule({ ALERT_CHECK_INTERVAL_MS: '1000' })['alert-check'], 300_000);
    assert.equal(maintenanceSchedule({})['llm-calls-retention'], 86_400_000);
    assert.equal(maintenanceSchedule({})['email-fetch'], 60_000);
  });
});
