import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Only the "through the real mailer" tests reach nodemailer; nothing in this file can send mail.
const nodemailerSend = vi.fn();
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail: nodemailerSend }) } }));

import {
  deliveryKeys, describeFiles, encodedAttachmentBytes, PicForwardingService, rawBytesFitting, type ForwardAttachment, type ForwardMessage,
} from './pic-forwarding.service';
import { MailerService, type OutgoingMail } from '../mail/mailer.service';
import type { PicContactRecord } from './pic-registry.service';

// Synthetic placeholders — real PIC or customer numbers and addresses never enter the repository.
const PIC_PRIMARY = '628000000001';
const PIC_STANDBY = '628000000002';
const SENDER = '628000000007';

const pic = (patch: Partial<PicContactRecord> = {}): PicContactRecord => ({
  id: 'pic-1', category: 'SALES', routing_key: 'SALES', name: 'Sales PIC', wa_number: PIC_PRIMARY,
  email: 'sales.pic@integra.test', priority: 10, active: true, source: 'database', ...patch,
});

const message = (patch: Partial<ForwardMessage> = {}): ForwardMessage => ({
  inbound_message_id: 'inbound-1', category: 'SALES',
  text: 'Butuh kayu jati 5 kubik untuk proyek kami.',
  summary: 'Customer asks for 5 m3 of teak.', ...patch,
});

const sender = { wa_number: SENDER, name: 'Budi' };

/** No settled delivery on record, no earlier email in the thread, and every write accepted. */
const freshDb = () => ({ query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }) });

type MailerMock = { send: ReturnType<typeof vi.fn>; endpoint: () => string; messageIdDomain: () => string };
const mailerWith = (send: ReturnType<typeof vi.fn>): MailerMock => ({
  send, endpoint: () => 'smtp://smtp.test:465', messageIdDomain: () => 'integra.test',
});
const mailerOk = () => mailerWith(vi.fn(async (mail: OutgoingMail) => ({ message_id: mail.message_id, response_code: 250 })));
const mailerFailing = (error = new Error('SMTP ECONNECTION: connect refused')) => mailerWith(vi.fn().mockRejectedValue(error));
const sentMail = (mailer: MailerMock, index = 0): OutgoingMail => mailer.send.mock.calls[index]![0];

const registryWith = (...chain: PicContactRecord[]) => ({ isConfidential: vi.fn(async () => false), resolveChainByKey: vi.fn(async () => [...chain]) });

/** One chain per desk, so tests can tell the product desk from the general one. */
const registryByKey = (desks: Record<string, PicContactRecord[]>) => ({
  isConfidential: vi.fn(async (_category: string) => false),
  resolveChainByKey: vi.fn(async (key: string) => [...(desks[key] ?? [])]),
});

/** The CC/BCC lists from Settings → Email sender. Empty unless a test sets them. */
const recipientsWith = (cc: string[] = [], bcc: string[] = []) => ({ current: vi.fn(() => ({ cc: [...cc], bcc: [...bcc] })) });

const service = (parts: { mailer?: MailerMock; database?: unknown; registry?: unknown; recipients?: unknown; alerts?: unknown } = {}) =>
  new PicForwardingService(
    (parts.mailer ?? mailerOk()) as never,
    (parts.database ?? freshDb()) as never,
    (parts.registry ?? registryWith(pic())) as never,
    (parts.recipients ?? recipientsWith()) as never,
    parts.alerts as never,
  );

const writeCalls = (database: { query: ReturnType<typeof vi.fn> }) =>
  database.query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO delivery_attempts'));

describe('PicForwardingService', () => {
  beforeEach(() => {
    vi.stubEnv('DEVICE_TOKEN', 'test-device-token');
    vi.stubEnv('FRONTEND_URL', 'https://dashboard.test/');
    // The media allowlist and the token host come from these; the container's own .env must not
    // leak into the tests. gateway.test plays the device gateway that issued DEVICE_TOKEN.
    vi.stubEnv('MEDIA_URL_ALLOWED_HOSTS', '');
    vi.stubEnv('WA_GATEWAY_BASE_URL', 'https://chat.api.co.id/api/v1');
    vi.stubEnv('FORWARD_WA_URL', 'https://gateway.test/send');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  describe('forwardContent: the email', () => {
    it('mails the PIC the category, sender, summary and original text', async () => {
      const mailer = mailerOk();
      const result = await service({ mailer }).forwardContent(pic(), message(), sender);

      const mail = sentMail(mailer);
      expect(mail.to).toBe('sales.pic@integra.test');
      expect(mail.subject).toBe(`[SALES] WhatsApp dari Budi (${SENDER})`);
      for (const body of [mail.text, mail.html]) {
        expect(body).toContain('Sales PIC');
        expect(body).toContain(SENDER);
        expect(body).toContain('Customer asks for 5 m3 of teak.');
        expect(body).toContain('Butuh kayu jati 5 kubik untuk proyek kami.');
      }
      expect(mail.text).toContain('[SALES]');
      expect(mail.message_id).toBe(`<${deliveryKeys.forward('inbound-1', 'pic-1')}@integra.test>`);
      expect(result).toMatchObject({ sent: true, kind: 'PIC_FORWARD', gateway_message_id: mail.message_id });
    });

    it('carries a button that opens the customer chat in WhatsApp Web', async () => {
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic(), message(), { wa_number: `${SENDER}@s.whatsapp.net`, name: null });
      const mail = sentMail(mailer);
      expect(mail.html).toContain(`href="https://web.whatsapp.com/send?phone=${SENDER}"`);
      expect(mail.html).toContain('Chat pelanggan di WhatsApp Web');
      expect(mail.text).toContain(`Chat pelanggan di WhatsApp Web: https://web.whatsapp.com/send?phone=${SENDER}`);
      expect(mail.subject).toBe(`[SALES] WhatsApp dari ${SENDER}`);
    });

    it('marks the subject of a misconduct report as confidential, on the desk of record', async () => {
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic(), message({ category: 'HR', routing_key: 'HR_MISCONDUCT' }), sender);
      expect(sentMail(mailer).subject).toBe(`[CONFIDENTIAL] [HR] WhatsApp dari Budi (${SENDER})`);
      const chased = mailerOk();
      await service({ mailer: chased }).forwardContent(pic(), message({ urgent: true }), sender);
      expect(sentMail(chased).subject).toBe(`[URGENT] [SALES] WhatsApp dari Budi (${SENDER})`);
      // An ordinary HR message keeps the old subject.
      const plain = mailerOk();
      await service({ mailer: plain }).forwardContent(pic(), message({ category: 'HR', routing_key: 'HR' }), sender);
      expect(sentMail(plain).subject).toBe(`[HR] WhatsApp dari Budi (${SENDER})`);
    });

    it('leaves the button out when the sender id is not a phone number', async () => {
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic(), message(), { wa_number: '12345@lid' });
      expect(sentMail(mailer).html).not.toContain('web.whatsapp.com');
    });

    it('links the conversation on the dashboard when it knows which one it is', async () => {
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic(), message({ conversation_id: 'conv-1' }), sender);
      expect(sentMail(mailer).html).toContain('href="https://dashboard.test/conversations/conv-1"');
      expect(sentMail(mailer).text).toContain('Buka di dashboard: https://dashboard.test/conversations/conv-1');

      const without = mailerOk();
      await service({ mailer: without }).forwardContent(pic(), message(), sender);
      expect(sentMail(without).html).not.toContain('Buka di dashboard');
    });

    it('escapes whatever the customer wrote before it goes into the HTML', async () => {
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic(), message({ text: '<script>alert("x")</script> & co' }), { wa_number: SENDER, name: '<b>Budi</b>' });
      const { html } = sentMail(mailer);
      expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co');
      expect(html).toContain('&lt;b&gt;Budi&lt;/b&gt;');
      expect(html).not.toContain('<script>');
    });

    it('flags a message that needs manual review', async () => {
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic({ category: 'OTHERS' }), message({ category: 'OTHERS', needs_manual_review: true }), sender);
      expect(sentMail(mailer).text).toContain('Perlu tinjauan manual: ya');
    });

    it('records a SENT delivery_attempts row against the SMTP endpoint', async () => {
      const database = freshDb();
      await service({ database }).forwardContent(pic(), message(), sender);
      const [, values] = writeCalls(database)[0]!;
      expect(values[1]).toBe(deliveryKeys.forward('inbound-1', 'pic-1'));
      expect(values[2]).toBe('smtp://smtp.test:465');
      expect(values[3]).toBe('SENT');
      expect(values[4]).toBe(250);
      expect(values[6]).toBe('<forward-inbound-1-pic-1@integra.test>');
      expect(values[7]).toBe('PIC_FORWARD');
    });

    it('keeps the whole of a long message, and cuts only a runaway one', async () => {
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic(), message({ text: 'x'.repeat(5000) }), sender);
      expect(sentMail(mailer).text).not.toContain('(dipotong)');

      const runaway = mailerOk();
      await service({ mailer: runaway }).forwardContent(pic(), message({ text: 'x'.repeat(25_000) }), sender);
      expect(sentMail(runaway).text).toContain('(dipotong)');
    });
  });

  describe('threading', () => {
    it('answers the first email this PIC got about the conversation, so Gmail keeps one thread', async () => {
      const database = { query: vi.fn(async (sql: string) => String(sql).includes('JOIN delivery_attempts da')
        ? { rows: [{ gateway_message_id: '<forward-inbound-0-pic-1@integra.test>' }], rowCount: 1 }
        : { rows: [], rowCount: 0 }) };
      const mailer = mailerOk();
      await service({ mailer, database }).forwardContent(pic(), message({ conversation_id: 'conv-1' }), sender);

      expect(sentMail(mailer).in_reply_to).toBe('<forward-inbound-0-pic-1@integra.test>');
      const [, values] = database.query.mock.calls.find(([sql]) => String(sql).includes('JOIN delivery_attempts da'))!;
      expect(values).toEqual(['conv-1', 'pic-1', 'inbound-1']);
    });

    it('starts a new thread when there is no earlier email, or no conversation to look in', async () => {
      const database = freshDb();
      const mailer = mailerOk();
      await service({ mailer, database }).forwardContent(pic(), message(), sender);
      expect(sentMail(mailer).in_reply_to).toBeNull();
      expect(database.query.mock.calls.some(([sql]) => String(sql).includes('JOIN delivery_attempts da'))).toBe(false);
    });
  });

  describe('idempotency', () => {
    it('skips a send that already settled, without fetching anything', async () => {
      const mailer = mailerOk();
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const database = { query: vi.fn().mockResolvedValue({ rows: [{ '?column?': 1 }], rowCount: 1 }) };
      const result = await service({ mailer, database }).forwardContent(pic(), message({
        attachment: { type: 'document', mime_type: 'application/pdf', media_url: 'https://gateway.test/media/abc' },
      }), sender);
      expect(result).toMatchObject({ sent: false, duplicate: true });
      expect(mailer.send).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('treats a previous FAILED attempt as retryable', async () => {
      const database = freshDb();
      await service({ database }).forwardContent(pic(), message(), sender);
      const [sql, values] = database.query.mock.calls[0]!;
      // The duplicate probe deliberately ignores FAILED rows, so a retry is allowed through.
      expect(sql).toContain("status <> 'FAILED'");
      expect(values).toEqual([deliveryKeys.forward('inbound-1', 'pic-1'), 'PIC_FORWARD']);
    });

    it('updates the existing row in place rather than inserting a duplicate', async () => {
      const database = freshDb();
      await service({ database }).forwardContent(pic(), message(), sender);
      const [sql] = writeCalls(database)[0]!;
      expect(sql).toContain('ON CONFLICT (idempotency_key, kind) DO UPDATE');
    });

    it('uses one key namespace per kind of send', () => {
      expect(deliveryKeys.forward('m1', 'p1')).toBe('forward-m1-p1');
      expect(deliveryKeys.reply('m1')).toBe('reply-m1');
      // `contact` is gone: the PIC's details travel inside the auto-reply, not as a separate send.
      expect(deliveryKeys).not.toHaveProperty('contact');
    });
  });

  describe('mail failure', () => {
    it('records FAILED and reports the send as unsuccessful', async () => {
      const database = freshDb();
      const result = await service({ mailer: mailerFailing(), database }).forwardContent(pic(), message(), sender);
      expect(result).toMatchObject({ sent: false, kind: 'PIC_FORWARD' });
      expect(result.error).toContain('SMTP ECONNECTION');
      const [, values] = writeCalls(database)[0]!;
      expect(values[3]).toBe('FAILED');
      expect(values[5]).toContain('SMTP ECONNECTION');
    });

    it('lets the very next attempt through, so a transient outage is recoverable', async () => {
      const database = freshDb();
      const failed = await service({ mailer: mailerFailing(), database }).forwardContent(pic(), message(), sender);
      expect(failed.sent).toBe(false);

      const mailer = mailerOk();
      const retry = await service({ mailer, database }).forwardContent(pic(), message(), sender);
      expect(retry.sent).toBe(true);
      expect(retry.duplicate).toBeUndefined();
      expect(mailer.send).toHaveBeenCalledTimes(1);
    });
  });

  describe('CC and BCC copies from Settings', () => {
    const standby = pic({ id: 'pic-2', name: 'Sales PIC (standby)', wa_number: PIC_STANDBY, email: 'standby@integra.test', priority: 20 });

    it('adds the CC and BCC lists to the forward', async () => {
      const mailer = mailerOk();
      const recipients = recipientsWith(['manager@integra.test'], ['audit@integra.test', 'archive@integra.test']);
      await service({ mailer, recipients }).forwardContent(pic(), message(), sender);
      expect(sentMail(mailer)).toMatchObject({
        to: 'sales.pic@integra.test', cc: ['manager@integra.test'], bcc: ['audit@integra.test', 'archive@integra.test'],
      });
    });

    it('carries no copies while both lists are empty', async () => {
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic(), message(), sender);
      expect(sentMail(mailer)).toMatchObject({ cc: [], bcc: [] });
    });

    it('leaves the addressed PIC out of both lists, whatever the case of their address', async () => {
      const mailer = mailerOk();
      const recipients = recipientsWith(['sales.pic@integra.test', 'manager@integra.test'], ['sales.pic@integra.test', 'audit@integra.test']);
      await service({ mailer, recipients }).forwardContent(pic({ email: ' Sales.PIC@integra.test ' }), message(), sender);
      expect(sentMail(mailer)).toMatchObject({ to: 'Sales.PIC@integra.test', cc: ['manager@integra.test'], bcc: ['audit@integra.test'] });
    });

    it('copies the forward on every desk, including the fallback PIC, without copying that PIC to itself', async () => {
      const mailer = mailerWith(vi.fn()
        .mockRejectedValueOnce(new Error('SMTP 550: mailbox unavailable'))
        .mockImplementationOnce(async (mail: OutgoingMail) => ({ message_id: mail.message_id, response_code: 250 })));
      const recipients = recipientsWith(['standby@integra.test', 'manager@integra.test'], ['audit@integra.test']);
      await service({ mailer, recipients, registry: registryWith(pic(), standby) }).forwardToCategory(message({ category: 'HR' }), sender);
      expect(sentMail(mailer, 0)).toMatchObject({ to: 'sales.pic@integra.test', cc: ['standby@integra.test', 'manager@integra.test'], bcc: ['audit@integra.test'] });
      expect(sentMail(mailer, 1)).toMatchObject({ to: 'standby@integra.test', cc: ['manager@integra.test'], bcc: ['audit@integra.test'] });
    });

    describe('a report of misconduct (2026-12-11)', () => {
      const recipients = () => recipientsWith(['manager@integra.test'], ['audit@integra.test']);
      const hrPic = pic({ id: 'pic-hr', name: 'HR PIC', routing_key: 'HR', category: 'HR', email: 'hr.pic@integra.test' });
      const confidentialPic = pic({ id: 'pic-mis', name: 'Misconduct PIC', routing_key: 'HR_MISCONDUCT', category: 'HR', email: 'confidential@integra.test' });
      const report = (patch: Partial<ForwardMessage> = {}) => message({ category: 'HR', routing_key: 'HR_MISCONDUCT', ...patch });

      it('goes to the dedicated PIC only, with no CC and no BCC', async () => {
        const mailer = mailerOk();
        await service({ mailer, recipients: recipients(), registry: registryByKey({ HR_MISCONDUCT: [confidentialPic], HR: [hrPic] }) })
          .forwardToCategory(report(), sender);
        expect(sentMail(mailer)).toMatchObject({ to: 'confidential@integra.test', cc: [], bcc: [] });
      });

      it('carries no copies when it falls back to the HR PIC, the desk of record still HR_MISCONDUCT', async () => {
        const mailer = mailerOk();
        await service({ mailer, recipients: recipients(), registry: registryByKey({ HR_MISCONDUCT: [], HR: [hrPic] }) })
          .forwardToCategory(report(), sender);
        expect(sentMail(mailer)).toMatchObject({ to: 'hr.pic@integra.test', cc: [], bcc: [] });
      });

      it('carries no copies when a later PIC in the chain takes it after the first one fails', async () => {
        const mailer = mailerWith(vi.fn()
          .mockRejectedValueOnce(new Error('SMTP 550: mailbox unavailable'))
          .mockImplementationOnce(async (mail: OutgoingMail) => ({ message_id: mail.message_id, response_code: 250 })));
        await service({ mailer, recipients: recipients(), registry: registryByKey({ HR_MISCONDUCT: [confidentialPic], HR: [hrPic] }) })
          .forwardToCategory(report(), sender);
        expect(sentMail(mailer, 0)).toMatchObject({ to: 'confidential@integra.test', cc: [], bcc: [] });
        expect(sentMail(mailer, 1)).toMatchObject({ to: 'hr.pic@integra.test', cc: [], bcc: [] });
      });

      it('carries no copies on a relayed follow-up, a resend or the sweeper, which all forward on the stored key', async () => {
        // A follow-up carries no label of its own, and a resend or the sweeper reads only the stored
        // category and routing key: the desk of record is all any of them has.
        for (const forward of [
          report({ inbound_message_id: 'inbound-follow-up', text: 'Ini fotonya', preferred_pic_id: 'pic-mis' }),
          report({ inbound_message_id: 'inbound-resend', summary: 'Resent from the dashboard.' }),
          report({ inbound_message_id: 'inbound-sweep', needs_manual_review: true }),
        ]) {
          const mailer = mailerOk();
          await service({ mailer, recipients: recipients(), registry: registryByKey({ HR_MISCONDUCT: [confidentialPic] }) }).forwardToCategory(forward, sender);
          expect(sentMail(mailer)).toMatchObject({ to: 'confidential@integra.test', cc: [], bcc: [] });
        }
        const direct = mailerOk();
        await service({ mailer: direct, recipients: recipients() }).forwardContent(confidentialPic, report(), sender);
        expect(sentMail(direct)).toMatchObject({ cc: [], bcc: [] });
      });

      describe('sent to Internal Audit (2026-12-22)', () => {
        const auditPic = pic({ id: 'pic-audit', name: 'Audit PIC', routing_key: 'INTERNAL_AUDIT', category: 'INTERNAL_AUDIT', email: 'audit.pic@integra.test' });
        const general = pic({ id: 'pic-general', routing_key: 'OTHERS', category: 'OTHERS', email: 'general@integra.test' });
        const toAudit = report({ category: 'INTERNAL_AUDIT', routing_key: 'INTERNAL_AUDIT_MISCONDUCT', conversation_id: 'c-1' });

        it('reaches its PIC alone, marked, and not as a diversion', async () => {
          const mailer = mailerOk();
          await service({ mailer, recipients: recipients(), registry: registryByKey({ INTERNAL_AUDIT: [auditPic], HR: [hrPic], OTHERS: [general] }) }).forwardToCategory(toAudit, sender);
          const mail = sentMail(mailer);
          expect(mail).toMatchObject({ to: 'audit.pic@integra.test', cc: [], bcc: [] });
          expect(mail.subject).toContain('[CONFIDENTIAL] [INTERNAL_AUDIT]');
          expect(mail.text).not.toContain('dialihkan dari tim');
        });

        it('reaches nobody else when unstaffed, even with the category not marked confidential, and raises the alert', async () => {
          const mailer = mailerOk();
          const alerts = { raise: vi.fn(async () => undefined) };
          const result = await service({ mailer, alerts, registry: registryByKey({ HR_MISCONDUCT: [confidentialPic], HR: [hrPic], OTHERS: [general] }) }).forwardToCategory(toAudit, sender);
          expect(result).toMatchObject({ sent: false, unrouted: true });
          expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ reason: 'confidential_unrouted', category: 'INTERNAL_AUDIT' }));
        });
      });

      it('still copies an ordinary HR forward, and a message on the HR desk that is not a report', async () => {
        const mailer = mailerOk();
        await service({ mailer, recipients: recipients(), registry: registryByKey({ HR: [hrPic] }) })
          .forwardToCategory(message({ category: 'HR', routing_key: 'HR' }), sender);
        expect(sentMail(mailer)).toMatchObject({ to: 'hr.pic@integra.test', cc: ['manager@integra.test'], bcc: ['audit@integra.test'] });
      });
    });

    describe('through the real mailer', () => {
      const credentials = { email: 'sender@integra.test', client_id: 'id', client_secret: 'secret', refresh_token: 'token' };
      const gmail = () => ({
        credentials: vi.fn().mockResolvedValue(credentials),
        senderEmail: vi.fn().mockResolvedValue(credentials.email),
        reportSuccess: vi.fn().mockResolvedValue(undefined),
        reportAuthFailure: vi.fn().mockResolvedValue(undefined),
      });
      const realMailer = () => new MailerService(gmail() as never);
      const recipients = recipientsWith(['manager@integra.test'], ['audit@integra.test']);

      beforeEach(() => {
        nodemailerSend.mockReset();
      });

      it('a refused CC address does not fail the forward or move it to the next PIC', async () => {
        nodemailerSend.mockResolvedValue({ messageId: '<x@integra.test>', response: '250 2.0.0 OK', rejected: ['manager@integra.test'] });
        const database = freshDb();
        const result = await service({ mailer: realMailer() as never, database, recipients, registry: registryWith(pic(), standby) })
          .forwardToCategory(message(), sender);
        expect(result).toMatchObject({ sent: true, pic: { id: 'pic-1' } });
        expect(nodemailerSend).toHaveBeenCalledTimes(1);
        expect(nodemailerSend.mock.calls[0]![0]).toMatchObject({ to: 'sales.pic@integra.test', cc: ['manager@integra.test'], bcc: ['audit@integra.test'] });
        expect(writeCalls(database)[0]![1][3]).toBe('SENT');
      });

      it('a refused PIC address still fails the forward, and the next PIC gets it', async () => {
        nodemailerSend
          .mockResolvedValueOnce({ messageId: '<x@integra.test>', response: '250 2.0.0 OK', rejected: ['sales.pic@integra.test'] })
          .mockResolvedValueOnce({ messageId: '<y@integra.test>', response: '250 2.0.0 OK', rejected: [] });
        const result = await service({ mailer: realMailer() as never, recipients, registry: registryWith(pic(), standby) })
          .forwardToCategory(message(), sender);
        expect(nodemailerSend).toHaveBeenCalledTimes(2);
        expect(result).toMatchObject({ sent: true, pic: { id: 'pic-2' } });
      });
    });
  });

  describe('forwardToCategory: one destination, sequential fallback', () => {
    const standby = pic({ id: 'pic-2', name: 'Sales PIC (standby)', wa_number: PIC_STANDBY, email: 'standby@integra.test', priority: 20 });

    it('sends only to the cheapest priority when it succeeds', async () => {
      const mailer = mailerOk();
      const result = await service({ mailer, registry: registryWith(pic(), standby) }).forwardToCategory(message(), sender);
      expect(mailer.send).toHaveBeenCalledTimes(1);
      expect(result.pic).toMatchObject({ id: 'pic-1' });
    });

    it('drops to the next priority when the primary PIC cannot be mailed', async () => {
      const mailer = mailerWith(vi.fn()
        .mockRejectedValueOnce(new Error('SMTP 550: mailbox unavailable'))
        .mockImplementationOnce(async (mail: OutgoingMail) => ({ message_id: mail.message_id, response_code: 250 })));
      const result = await service({ mailer, registry: registryWith(pic(), standby) }).forwardToCategory(message(), sender);
      expect(mailer.send).toHaveBeenCalledTimes(2);
      expect(sentMail(mailer, 1).to).toBe('standby@integra.test');
      expect(result).toMatchObject({ sent: true, gateway_message_id: '<forward-inbound-1-pic-2@integra.test>' });
      expect(result.pic).toMatchObject({ id: 'pic-2' });
    });

    it('passes over a PIC without an email, as it would an inactive one', async () => {
      const mailer = mailerOk();
      const result = await service({ mailer, registry: registryWith(pic({ email: null }), standby) }).forwardToCategory(message(), sender);
      expect(mailer.send).toHaveBeenCalledTimes(1);
      expect(sentMail(mailer).to).toBe('standby@integra.test');
      expect(result.pic).toMatchObject({ id: 'pic-2' });
    });

    it('is unrouted when nobody in the chain has an email, and says why', async () => {
      const mailer = mailerOk();
      const result = await service({ mailer, registry: registryWith(pic({ email: '  ' })) }).forwardToCategory(message(), sender);
      expect(mailer.send).not.toHaveBeenCalled();
      expect(result).toMatchObject({ sent: false, unrouted: true });
      expect(result.error).toContain('No active PIC with an email address');
    });

    it('records a failure instead of throwing when the category has no PIC', async () => {
      const database = freshDb();
      const mailer = mailerOk();
      const result = await service({ mailer, database, registry: registryWith() }).forwardToCategory(message(), sender);
      expect(mailer.send).not.toHaveBeenCalled();
      expect(result).toMatchObject({ sent: false, kind: 'PIC_FORWARD' });
      expect(result.error).toContain('No active PIC configured');
      expect(writeCalls(database)[0]![1][3]).toBe('FAILED');
    });
  });

  describe('forwardToCategory: product desk routing', () => {
    const doorsPic = pic({ id: 'pic-doors', routing_key: 'SALES_DOORS', name: 'Doors PIC', wa_number: '628000000003', email: 'doors@integra.test' });
    const generalPic = pic({ id: 'pic-general', name: 'Sales PIC' });

    it('sends to the routed product desk, not the general Sales desk', async () => {
      const mailer = mailerOk();
      const registry = registryByKey({ SALES_DOORS: [doorsPic], SALES: [generalPic] });
      const result = await service({ mailer, registry }).forwardToCategory(
        message({ routing_key: 'SALES_DOORS', routing_label: 'Pintu' }), sender);
      expect(registry.resolveChainByKey).toHaveBeenCalledWith('SALES_DOORS');
      expect(mailer.send).toHaveBeenCalledTimes(1);
      expect(sentMail(mailer).to).toBe('doors@integra.test');
      expect(sentMail(mailer).text).toContain('Tim: Pintu (SALES_DOORS)');
      expect(result.pic).toMatchObject({ id: 'pic-doors' });
    });

    it('falls back to the general Sales desk when every product-desk PIC is unreachable', async () => {
      const mailer = mailerWith(vi.fn()
        .mockRejectedValueOnce(new Error('SMTP 550: mailbox unavailable'))
        .mockImplementationOnce(async (mail: OutgoingMail) => ({ message_id: mail.message_id, response_code: 250 })));
      const registry = registryByKey({ SALES_DOORS: [doorsPic], SALES: [generalPic] });
      const result = await service({ mailer, registry }).forwardToCategory(message({ routing_key: 'SALES_DOORS' }), sender);
      expect(mailer.send).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({ sent: true, pic: { id: 'pic-general' } });
    });

    it('falls back to the general Sales desk when the product desk has emptied since routing', async () => {
      const registry = registryByKey({ SALES: [generalPic] });
      const result = await service({ registry }).forwardToCategory(message({ routing_key: 'SALES_DOORS' }), sender);
      expect(result).toMatchObject({ sent: true, pic: { id: 'pic-general' } });
    });

    it('does not list a PIC twice when they staff both desks', async () => {
      const mailer = mailerFailing();
      const registry = registryByKey({ SALES_DOORS: [generalPic], SALES: [generalPic] });
      await service({ mailer, registry }).forwardToCategory(message({ routing_key: 'SALES_DOORS' }), sender);
      expect(mailer.send).toHaveBeenCalledTimes(1);
    });

    it('tries the PIC named in the auto-reply first', async () => {
      const standby = pic({ id: 'pic-2', name: 'Sales PIC (standby)', wa_number: PIC_STANDBY, email: 'standby@integra.test', priority: 20 });
      const result = await service({ registry: registryWith(pic(), standby) }).forwardToCategory(message({ preferred_pic_id: 'pic-2' }), sender);
      expect(result.pic).toMatchObject({ id: 'pic-2' });
    });

    it('a general-desk message carries no Desk line and goes to its own category first', async () => {
      const mailer = mailerOk();
      const registry = registryByKey({ SALES: [generalPic] });
      await service({ mailer, registry }).forwardToCategory(message(), sender);
      expect(registry.resolveChainByKey.mock.calls.map(([key]) => key)).toEqual(['SALES', 'OTHERS']);
      expect(sentMail(mailer).text).not.toContain('Tim:');
      expect(sentMail(mailer).text).not.toContain('Catatan:');
    });

    it('names every desk it tried when nobody at all is reachable', async () => {
      const result = await service({ registry: registryByKey({}) }).forwardToCategory(message({ routing_key: 'SALES_DOORS' }), sender);
      expect(result.error).toContain('SALES_DOORS -> SALES -> OTHERS');
    });
  });

  describe('a confidential category (Phase 2, item 8)', () => {
    const general = pic({ id: 'pic-others', category: 'OTHERS', routing_key: 'OTHERS', email: 'general@integra.test' });
    const audit = pic({ id: 'pic-audit', category: 'INTERNAL_AUDIT', routing_key: 'INTERNAL_AUDIT', email: 'audit@integra.test' });
    const confidential = (desks: Record<string, PicContactRecord[]>) => ({ ...registryByKey(desks), isConfidential: vi.fn(async () => true) });
    const report = message({ category: 'INTERNAL_AUDIT', routing_key: 'INTERNAL_AUDIT', conversation_id: 'c-1' });

    it('reaches nobody and raises an alert when its own team is unstaffed', async () => {
      const mailer = mailerOk();
      const alerts = { raise: vi.fn().mockResolvedValue(true) };
      const result = await service({ mailer, alerts, registry: confidential({ OTHERS: [general], HR: [general] }) }).forwardToCategory(report, sender);
      expect(result).toMatchObject({ sent: false, unrouted: true });
      expect(mailer.send).not.toHaveBeenCalled();
      expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ conversation_id: 'c-1', reason: 'confidential_unrouted' }));
    });

    it('goes to its own PIC without the CC and BCC copies', async () => {
      const mailer = mailerOk();
      const result = await service({ mailer, registry: confidential({ INTERNAL_AUDIT: [audit], OTHERS: [general] }), recipients: recipientsWith(['boss@integra.test'], ['log@integra.test']) }).forwardToCategory(report, sender);
      expect(result).toMatchObject({ sent: true, pic: { id: 'pic-audit' } });
      expect(sentMail(mailer)).toMatchObject({ to: 'audit@integra.test', cc: [], bcc: [] });
    });

    it('does not say who wrote, not even where the text repeats it', async () => {
      const mailer = mailerOk();
      const from = { wa_number: '6281234567890', name: 'Rahmat Contoh' };
      await service({ mailer, registry: confidential({ INTERNAL_AUDIT: [audit] }) })
        .forwardToCategory({ ...report, text: 'Saya Rahmat Contoh (0812-3456-7890), mau lapor soal gudang.' }, from);
      const mail = sentMail(mailer);
      const all = `${mail.subject}\n${mail.text}\n${mail.html}`;
      for (const part of ['Rahmat', '81234567890', '3456-7890', 'web.whatsapp.com', 'wa.me']) expect(all).not.toContain(part);
      expect(mail.text).toContain('Pelapor 7890');
      expect(mail.text).toContain('mau lapor soal gudang');
      expect(mail.text).toContain('Take over');
    });

    it('is not sent on to the General PIC when its own mailbox fails', async () => {
      const mailer = mailerFailing();
      const result = await service({ mailer, registry: confidential({ INTERNAL_AUDIT: [audit], OTHERS: [general] }) }).forwardToCategory(report, sender);
      expect(result.sent).toBe(false);
      expect(mailer.send).toHaveBeenCalledOnce();
    });
  });

  describe('forwardToCategory: General PIC catch-all', () => {
    const generalPic = pic({ id: 'pic-others', category: 'OTHERS', routing_key: 'OTHERS', name: 'General PIC', wa_number: '628000000009', email: 'general@integra.test' });

    it('forwards to General PIC when the whole category is unstaffed, and says so', async () => {
      const mailer = mailerOk();
      const registry = registryByKey({ OTHERS: [generalPic] });
      const result = await service({ mailer, registry }).forwardToCategory(message({ category: 'HR', routing_key: 'HR' }), sender);
      expect(result).toMatchObject({ sent: true, pic: { id: 'pic-others' } });
      expect(sentMail(mailer).to).toBe('general@integra.test');
      expect(sentMail(mailer).text).toContain('Catatan: dialihkan dari tim HR');
    });

    it('reaches General PIC from a product desk when both Sales desks are empty', async () => {
      const registry = registryByKey({ OTHERS: [generalPic] });
      const result = await service({ registry }).forwardToCategory(message({ routing_key: 'SALES_DOORS' }), sender);
      expect(result).toMatchObject({ sent: true, pic: { id: 'pic-others' } });
    });

    it('an OTHERS message asks for its desk only once', async () => {
      const registry = registryByKey({ OTHERS: [generalPic] });
      await service({ registry }).forwardToCategory(message({ category: 'OTHERS' }), sender);
      expect(registry.resolveChainByKey.mock.calls.map(([key]) => key)).toEqual(['OTHERS']);
    });

    it('marks the outcome unrouted when every desk is empty, so the caller does not retry', async () => {
      const mailer = mailerOk();
      const result = await service({ mailer, registry: registryByKey({}) }).forwardToCategory(message(), sender);
      expect(mailer.send).not.toHaveBeenCalled();
      expect(result).toMatchObject({ sent: false, unrouted: true });
    });

    it('a mail failure is not unrouted — it stays retryable', async () => {
      const result = await service({ mailer: mailerFailing(), registry: registryByKey({ SALES: [pic()] }) }).forwardToCategory(message(), sender);
      expect(result.sent).toBe(false);
      expect(result.unrouted).toBeUndefined();
    });
  });

  describe('attachments travel inside the email (FR-05)', () => {
    const withCv = message({
      category: 'JOB',
      attachment: { type: 'document', mime_type: 'application/pdf', filename: 'CV_Budi.pdf', media_url: 'https://gateway.test/media/abc123' },
    });

    it('downloads the media with DEVICE_TOKEN and attaches the file itself', async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      const mailer = mailerOk();

      await service({ mailer }).forwardContent(pic({ category: 'JOB', name: 'Recruitment Team' }), withCv, sender);

      expect(fetchMock).toHaveBeenCalledWith('https://gateway.test/media/abc123', expect.objectContaining({
        headers: { Authorization: 'Bearer test-device-token' },
      }));
      const [file] = sentMail(mailer).attachments!;
      expect(file).toMatchObject({ filename: 'CV_Budi.pdf', contentType: 'application/pdf' });
      expect(Buffer.isBuffer(file!.content)).toBe(true);
      expect(file!.content).toHaveLength(3);
      expect(sentMail(mailer).text).toContain('Lampiran: CV_Budi.pdf (terlampir)');
    });

    it('gives a nameless file an extension the PIC can open', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1]), { status: 200 })));
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic(), message({
        attachment: { type: 'document', mime_type: 'application/pdf', filename: null, media_url: 'https://gateway.test/media/abc123?token=x' },
      }), sender);
      expect(sentMail(mailer).attachments![0]!.filename).toBe('abc123.pdf');
    });

    it('never puts the raw gateway media URL in front of the PIC', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1]), { status: 200 })));
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic({ category: 'JOB' }), withCv, sender);
      expect(sentMail(mailer).text).not.toContain('https://gateway.test/media/abc123');
      expect(sentMail(mailer).html).not.toContain('https://gateway.test/media/abc123');
    });

    it('still forwards the message when the media download fails', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nope', { status: 403 })));
      const mailer = mailerOk();
      const result = await service({ mailer }).forwardContent(pic({ category: 'JOB' }), withCv, sender);
      expect(result.sent).toBe(true);
      expect(sentMail(mailer).attachments).toEqual([]);
      expect(sentMail(mailer).text).toContain('gagal disalin');
    });

    it('sends a file too big for Gmail as a note instead of an attachment', async () => {
      vi.stubEnv('FORWARD_ATTACHMENT_MAX_BYTES', '2');
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200 })));
      const mailer = mailerOk();
      const result = await service({ mailer }).forwardContent(pic({ category: 'JOB' }), withCv, sender);
      expect(result.sent).toBe(true);
      expect(sentMail(mailer).attachments).toEqual([]);
      expect(sentMail(mailer).text).toContain('tidak bisa dilampirkan');
    });

    it('sanitises a hostile filename before it reaches the mail client', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1]), { status: 200 })));
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic({ category: 'JOB' }), message({
        category: 'JOB',
        attachment: { type: 'document', mime_type: 'application/pdf', filename: '../../etc/passwd', media_url: 'https://gateway.test/media/abc' },
      }), sender);
      expect(sentMail(mailer).attachments![0]!.filename).toBe('.._.._etc_passwd.pdf');
    });

    it('downloads a public gateway link without DEVICE_TOKEN and names it from the URL and MIME type', async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2]), { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic(), message({
        attachment: { type: 'image', mime_type: 'image/jpeg', filename: null, media_url: 'https://chat.api.co.id/uploads/media/abc123' },
      }), sender);
      expect(fetchMock).toHaveBeenCalledWith('https://chat.api.co.id/uploads/media/abc123', expect.objectContaining({ headers: {} }));
      expect(sentMail(mailer).attachments![0]).toMatchObject({ filename: 'abc123.jpg', contentType: 'image/jpeg' });
    });

    it('uses the file name the sender gave a document from the public gateway', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1]), { status: 200 })));
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic({ category: 'JOB' }), message({
        category: 'JOB',
        attachment: { type: 'document', mime_type: 'application/pdf', filename: 'CV_Budi_2026.pdf', media_url: 'https://chat.api.co.id/uploads/media/x1.pdf' },
      }), sender);
      expect(sentMail(mailer).attachments![0]!.filename).toBe('CV_Budi_2026.pdf');
    });

    it('does not download from a host off the allowlist, and says the file is not available', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const mailer = mailerOk();
      const result = await service({ mailer }).forwardContent(pic(), message({
        attachment: { type: 'image', mime_type: 'image/jpeg', media_url: 'https://evil.example.test/steal-token' },
      }), sender);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.sent).toBe(true);
      expect(sentMail(mailer).attachments).toEqual([]);
      expect(sentMail(mailer).text).toContain('Lampiran: image/jpeg (file tidak tersedia, minta ulang ke pengirim)');
    });

    it('cannot be talked past 18 MB by FORWARD_ATTACHMENT_MAX_BYTES', async () => {
      vi.stubEnv('FORWARD_ATTACHMENT_MAX_BYTES', String(100 * 1024 * 1024));
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1]), {
        status: 200, headers: { 'content-length': String(18 * 1024 * 1024 + 1) },
      })));
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic({ category: 'JOB' }), withCv, sender);
      expect(sentMail(mailer).attachments).toEqual([]);
      expect(sentMail(mailer).text).toContain('lebih dari 18 MB');
    });

    it('mentions a non-text attachment that arrived without a URL', async () => {
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic(), message({ attachment: { type: 'image' } }), sender);
      expect(sentMail(mailer).text).toContain('Lampiran: image (file tidak tersedia, minta ulang ke pengirim)');
    });
  });

  describe('a message that came by email (Phase 2, item 3)', () => {
    const customer = { wa_number: 'budi@maju.test', name: 'Budi' };
    const withInbox = (mailer: MailerMock, gmail: unknown = undefined) => new PicForwardingService(
      mailer as never, freshDb() as never, registryWith(pic()) as never, recipientsWith() as never, undefined,
      gmail as never, { senderEmail: async () => 'info@integra.test' } as never,
    );

    it('tells the PIC to answer by email with the mailbox in copy, and mentions no WhatsApp', async () => {
      const mailer = mailerOk();
      await withInbox(mailer).forwardContent(pic(), message(), customer);
      const mail = sentMail(mailer);
      expect(mail.subject).toBe('[SALES] Email dari Budi (budi@maju.test)');
      expect(mail.html).toContain('mailto:budi%40maju.test?cc=info%40integra.test');
      expect(mail.text).toContain('Balas pelanggan lewat email: budi@maju.test, dengan CC info@integra.test');
      expect(`${mail.text}${mail.html}`).not.toMatch(/WhatsApp/i);
    });

    it('attaches every file from the mailbox, without a link to it', async () => {
      const mailer = mailerOk();
      const file = vi.fn(async (url: string) => (url.endsWith('/2')
        ? { ok: false, reason: 'failed', status: 500, bytes: null } : { ok: true, content: Buffer.from('isi'), contentType: 'application/pdf' }));
      const attachment = (part: string, filename: string): ForwardAttachment => ({ type: 'document', mime_type: 'application/pdf', media_url: `gmail://message/m1/${part}`, filename });
      await withInbox(mailer, { file }).forwardContent(pic(), message({ attachments: [attachment('1', 'spek.pdf'), attachment('2', 'denah.pdf')] }), customer);
      const mail = sentMail(mailer);
      expect(mail.attachments).toEqual([expect.objectContaining({ filename: 'spek.pdf', content: Buffer.from('isi') })]);
      expect(mail.text).toContain('denah.pdf');
      expect(`${mail.text}${mail.html}`).not.toContain('gmail://');
    });
  });

  describe('several attachments: a clarified OTHERS conversation (2026-10-30)', () => {
    const MB = 1024 * 1024;
    const video = (n: number, patch: Partial<ForwardAttachment> = {}): ForwardAttachment => ({
      type: 'video', mime_type: 'video/mp4', media_url: `https://chat.api.co.id/media/v${n}.mp4`, earlier: true, ...patch,
    });
    const clarified = (attachments: ForwardAttachment[]) => message({
      category: 'SUPPLIER', text: 'Kami pabrik rel geser dan engsel', attachments,
      // The single attachment of the burst is ignored once the list is given.
      attachment: { type: 'image', media_url: 'https://chat.api.co.id/media/ignored.jpg' },
    });
    /** Serves each media URL from a map; anything else is a 404. */
    const serving = (files: Record<string, Response | (() => Response)>) => {
      const fetchMock = vi.fn(async (url: string) => {
        const file = files[url];
        return typeof file === 'function' ? file() : file ?? new Response('missing', { status: 404 });
      });
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    };
    const bytes = (size: number) => new Response(new Uint8Array(size), { status: 200 });

    it('attaches every file oldest first, and tells the new desk what came before', async () => {
      const fetchMock = serving({
        'https://chat.api.co.id/media/v1.mp4': bytes(3), 'https://chat.api.co.id/media/v2.mp4': bytes(4),
        'https://chat.api.co.id/media/v3.mp4': bytes(5), 'https://chat.api.co.id/media/now.jpg': bytes(6),
      });
      const mailer = mailerOk();
      const result = await service({ mailer }).forwardContent(pic({ category: 'SUPPLIER' }), clarified([
        video(1), video(2), video(3), { type: 'image', mime_type: 'image/jpeg', media_url: 'https://chat.api.co.id/media/now.jpg' },
      ]), sender);

      expect(result.sent).toBe(true);
      const mail = sentMail(mailer);
      expect(mail.attachments!.map((file) => [file.filename, file.content.length])).toEqual([['v1.mp4', 3], ['v2.mp4', 4], ['v3.mp4', 5], ['now.jpg', 6]]);
      // Same download rules as one file: the public gateway is fetched without the token.
      expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('https://chat.api.co.id/media/ignored.jpg');
      for (const [, init] of fetchMock.mock.calls) expect(init).toMatchObject({ headers: {}, redirect: 'manual' });
      expect(mail.text).toContain('Diperjelas: Dikirim sebelumnya tanpa keterangan: 3 video.');
      expect(mail.text).toContain('Lampiran: v1.mp4 (video, terlampir)\nv2.mp4 (video, terlampir)\nv3.mp4 (video, terlampir)\nnow.jpg (gambar, terlampir)');
      expect(mail.html).toContain('Dikirim sebelumnya tanpa keterangan: 3 video.');
    });

    it("keeps the email under Gmail's 25 MB and links what no longer fits", async () => {
      serving({
        'https://chat.api.co.id/media/v1.mp4': () => bytes(12 * MB),
        // Declared bigger than what is left: refused before the body is read.
        'https://chat.api.co.id/media/v2.mp4': () => new Response(new Uint8Array(1), { status: 200, headers: { 'content-length': String(12 * MB) } }),
        'https://chat.api.co.id/media/v3.mp4': () => bytes(1024),
      });
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic(), clarified([video(1), video(2), video(3)]), sender);

      const mail = sentMail(mailer);
      expect(mail.attachments!.map((file) => file.filename)).toEqual(['v1.mp4', 'v3.mp4']);
      const total = mail.attachments!.reduce((sum, file) => sum + encodedAttachmentBytes(file.content.length), 0);
      expect(total).toBeLessThan(24_000_000);
      expect(mail.text).toContain('v2.mp4 (video, tidak muat di email: https://chat.api.co.id/media/v2.mp4)');
      expect(mail.html).toContain('<a href="https://chat.api.co.id/media/v2.mp4"');
    });

    it('links a file it could not fetch, or one over the per-file cap', async () => {
      vi.stubEnv('FORWARD_ATTACHMENT_MAX_BYTES', String(1 * MB));
      serving({
        'https://chat.api.co.id/media/v1.mp4': () => new Response('nope', { status: 403 }),
        'https://chat.api.co.id/media/v2.mp4': () => new Response(new Uint8Array(1), { status: 200, headers: { 'content-length': String(2 * MB) } }),
      });
      const mailer = mailerOk();
      const result = await service({ mailer }).forwardContent(pic(), clarified([video(1), video(2)]), sender);
      expect(result.sent).toBe(true);
      const mail = sentMail(mailer);
      expect(mail.attachments).toEqual([]);
      expect(mail.text).toContain('v1.mp4 (video, gagal disalin: https://chat.api.co.id/media/v1.mp4)');
      expect(mail.text).toContain('v2.mp4 (video, lebih dari 1 MB: https://chat.api.co.id/media/v2.mp4)');
    });

    it('treats a host off the allowlist as no file at all: not fetched, not linked, not named', async () => {
      const fetchMock = serving({});
      const mailer = mailerOk();
      const svc = service({ mailer });
      const warn = vi.spyOn((svc as unknown as { logger: { warn: (line: string) => void } }).logger, 'warn').mockImplementation(() => undefined);
      await svc.forwardContent(pic(), clarified([video(1, { media_url: 'https://elsewhere.example.test/secret-v.mp4' })]), sender);
      expect(fetchMock).not.toHaveBeenCalled();
      const mail = sentMail(mailer);
      expect(mail.text).toContain('Lampiran: video/mp4 (video, file tidak tersedia, minta ulang ke pengirim)');
      for (const body of [mail.text, mail.html]) {
        expect(body).not.toContain('elsewhere.example.test');
        expect(body).not.toContain('secret-v');
      }
      expect(warn.mock.calls.some(([line]) => line.includes('"event":"media_host_not_allowed"') && line.includes('elsewhere.example.test'))).toBe(true);
    });

    it('does not link an allowlisted file that redirects off the allowlist', async () => {
      serving({ 'https://chat.api.co.id/media/v1.mp4': () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.test/v1.mp4' } }) });
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic(), clarified([video(1)]), sender);
      const mail = sentMail(mailer);
      expect(mail.attachments).toEqual([]);
      expect(mail.text).toContain('v1.mp4 (video, file tidak tersedia, minta ulang ke pengirim)');
      expect(mail.text).not.toContain('chat.api.co.id/media');
      expect(mail.html).not.toContain('elsewhere.example.test');
    });

    it('never links a file off the allowlist past ten files either', async () => {
      const files = [...Array.from({ length: 10 }, (_, index) => video(index + 1)), video(11, { media_url: 'https://elsewhere.example.test/v11.mp4' })];
      serving(Object.fromEntries(files.slice(0, 10).map((file) => [file.media_url!, () => bytes(1)])));
      const mailer = mailerOk();
      // Past the tenth file an allowlisted link is linked; one off the allowlist still is not.
      await service({ mailer }).forwardContent(pic(), clarified(files), sender);
      expect(sentMail(mailer).text).toContain('video/mp4 (video, file tidak tersedia, minta ulang ke pengirim)');
      expect(sentMail(mailer).text).not.toContain('elsewhere.example.test');
    });

    it('sends the token only to the device gateway, and never puts its link in the email', async () => {
      const fetchMock = serving({ 'https://gateway.test/media/abc': () => new Response('gone', { status: 500 }) });
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic(), clarified([video(1, { media_url: 'https://gateway.test/media/abc' })]), sender);
      expect(fetchMock.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: 'Bearer test-device-token' } });
      const mail = sentMail(mailer);
      expect(mail.text).not.toContain('https://gateway.test/media/abc');
      expect(mail.html).not.toContain('https://gateway.test/media/abc');
      expect(mail.text).toContain('abc (video, gagal disalin, minta ulang ke pengirim)');
    });

    it('links the rest past ten files, without downloading them', async () => {
      const files = Array.from({ length: 12 }, (_, index) => video(index + 1));
      const fetchMock = serving(Object.fromEntries(files.map((file) => [file.media_url!, () => bytes(1)])));
      const mailer = mailerOk();
      await service({ mailer }).forwardContent(pic(), clarified(files), sender);
      expect(fetchMock).toHaveBeenCalledTimes(10);
      expect(sentMail(mailer).attachments).toHaveLength(10);
      expect(sentMail(mailer).text).toContain('Dikirim sebelumnya tanpa keterangan: 12 video.');
    });

    it('does not send or fetch again once the forward settled', async () => {
      const fetchMock = serving({});
      const mailer = mailerOk();
      const database = { query: vi.fn().mockResolvedValue({ rows: [{ '?column?': 1 }], rowCount: 1 }) };
      const result = await service({ mailer, database }).forwardContent(pic(), clarified([video(1), video(2)]), sender);
      expect(result).toMatchObject({ sent: false, duplicate: true });
      expect(mailer.send).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sizes base64 parts so a file that fits is never refused', () => {
      for (const size of [0, 1, 56, 57, 58, 1000, 12 * MB, 17 * MB]) {
        expect(rawBytesFitting(encodedAttachmentBytes(size))).toBeGreaterThanOrEqual(size);
        expect(encodedAttachmentBytes(size)).toBeGreaterThanOrEqual(Math.ceil(size / 3) * 4);
      }
      expect(rawBytesFitting(0)).toBe(0);
      expect(describeFiles([{ type: 'video' }, { type: 'image' }, { type: 'video' }, { type: 'document' }, { type: 'sticker' }]))
        .toBe('2 video, 1 gambar, 1 dokumen, 1 berkas');
      expect(describeFiles([])).toBeNull();
    });
  });
});
