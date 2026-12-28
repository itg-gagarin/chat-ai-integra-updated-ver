import { ServiceUnavailableException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sendMail = vi.fn();
const createTransport = vi.fn(() => ({ sendMail }));
vi.mock('nodemailer', () => ({ default: { createTransport: (...args: unknown[]) => createTransport(...(args as [])) } }));

import { GmailController } from './gmail.controller';
import { MailerService, maskAddress, type OutgoingMail } from './mailer.service';

const mail = (patch: Partial<OutgoingMail> = {}): OutgoingMail => ({
  to: 'pic@integra.test', subject: '[SALES] WhatsApp dari 628000000007', text: 'halo', html: '<p>halo</p>',
  message_id: '<forward-1-pic-1@integra.test>', ...patch,
});

const credentials = { email: 'sender@integra.test', client_id: 'client-id', client_secret: 'client-secret', refresh_token: 'refresh-token' };

const gmailConnected = () => ({
  credentials: vi.fn().mockResolvedValue(credentials),
  senderEmail: vi.fn().mockResolvedValue(credentials.email),
  reportSuccess: vi.fn().mockResolvedValue(undefined),
  reportAuthFailure: vi.fn().mockResolvedValue(undefined),
});

const smtpError = (patch: { responseCode?: number; code?: string; message?: string }) =>
  Object.assign(new Error(patch.message ?? 'smtp failure'), patch);

const accepted = { messageId: '<forward-1-pic-1@integra.test>', response: '250 2.0.0 OK', rejected: [] };

describe('MailerService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sendMail.mockReset();
    createTransport.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  /** Lets the back-off timers run, so a retried send settles. */
  const settle = async <T>(promise: Promise<T>) => {
    const outcome = promise.then((value) => ({ value }), (error: unknown) => ({ error: error as Error }));
    await vi.runAllTimersAsync();
    return outcome;
  };

  describe('the connected Gmail account', () => {
    it('logs in to smtp.gmail.com with the OAuth2 token, never a password, and sends as that account', async () => {
      sendMail.mockResolvedValue(accepted);
      const gmail = gmailConnected();
      const sent = await new MailerService(gmail as never).send(mail({ in_reply_to: '<root@integra.test>' }));

      expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({
        host: 'smtp.gmail.com', port: 465, secure: true,
        auth: { type: 'OAuth2', user: 'sender@integra.test', clientId: 'client-id', clientSecret: 'client-secret', refreshToken: 'refresh-token' },
      }));
      expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
        from: 'Integra Assistant <sender@integra.test>', to: 'pic@integra.test',
        messageId: '<forward-1-pic-1@integra.test>', inReplyTo: '<root@integra.test>', references: ['<root@integra.test>'],
      }));
      expect(sent).toEqual({ message_id: '<forward-1-pic-1@integra.test>', response_code: 250 });
      expect(gmail.reportSuccess).toHaveBeenCalled();
    });

    it('takes the sender name from FORWARD_EMAIL_NAME', async () => {
      vi.stubEnv('FORWARD_EMAIL_NAME', 'Integra Group');
      sendMail.mockResolvedValue(accepted);
      await new MailerService(gmailConnected() as never).send(mail());
      expect(sendMail.mock.calls[0]![0].from).toBe('Integra Group <sender@integra.test>');
    });

    it('fails the send, with the reason, while no account is connected', async () => {
      const gmail = { ...gmailConnected(), credentials: vi.fn().mockRejectedValue(new ServiceUnavailableException('Gmail pengirim belum dihubungkan.')) };
      await expect(new MailerService(gmail as never).send(mail())).rejects.toThrow('Gmail pengirim belum dihubungkan');
      expect(sendMail).not.toHaveBeenCalled();
    });

    it('reports a refused token to Settings and does not retry it', async () => {
      sendMail.mockRejectedValue(smtpError({ code: 'EAUTH', responseCode: 535, message: 'Username and Password not accepted' }));
      const gmail = gmailConnected();
      const outcome = await settle(new MailerService(gmail as never).send(mail()));
      expect((outcome as { error: Error }).error.message).toContain('SMTP 535');
      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(gmail.reportAuthFailure).toHaveBeenCalledWith(expect.stringContaining('SMTP 535'));
    });

    it('retries a temporary refusal and a dropped connection', async () => {
      sendMail
        .mockRejectedValueOnce(smtpError({ responseCode: 421, message: 'try again later' }))
        .mockRejectedValueOnce(smtpError({ code: 'ECONNECTION' }))
        .mockResolvedValueOnce(accepted);
      const outcome = await settle(new MailerService(gmailConnected() as never).send(mail()));
      expect(outcome).toEqual({ value: { message_id: accepted.messageId, response_code: 250 } });
      expect(sendMail).toHaveBeenCalledTimes(3);
    });

    it('gives up at once on an unknown mailbox, without blaming the token', async () => {
      sendMail.mockRejectedValue(smtpError({ responseCode: 550, message: 'No such user' }));
      const gmail = gmailConnected();
      const outcome = await settle(new MailerService(gmail as never).send(mail()));
      expect((outcome as { error: Error }).error.message).toContain('SMTP 550');
      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(gmail.reportAuthFailure).not.toHaveBeenCalled();
    });

    it('treats a rejected recipient as a failed send', async () => {
      sendMail.mockResolvedValue({ ...accepted, rejected: ['pic@integra.test'] });
      const outcome = await settle(new MailerService(gmailConnected() as never).send(mail()));
      expect((outcome as { error: Error }).error.message).toContain('SMTP 550');
    });

    it('passes CC and BCC to nodemailer', async () => {
      sendMail.mockResolvedValue(accepted);
      await new MailerService(gmailConnected() as never).send(mail({ cc: ['manager@integra.test'], bcc: ['audit@integra.test', 'archive@integra.test'] }));
      expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
        to: 'pic@integra.test', cc: ['manager@integra.test'], bcc: ['audit@integra.test', 'archive@integra.test'],
      }));
    });

    it('leaves CC and BCC out entirely when there are none', async () => {
      sendMail.mockResolvedValue(accepted);
      await new MailerService(gmailConnected() as never).send(mail({ cc: [], bcc: [] }));
      expect(sendMail.mock.calls[0]![0]).not.toHaveProperty('cc');
      expect(sendMail.mock.calls[0]![0]).not.toHaveProperty('bcc');
    });

    it('still counts the send as delivered when only a CC or BCC address is refused, and logs it masked', async () => {
      sendMail.mockResolvedValue({ ...accepted, rejected: ['manager@integra.test', { address: 'Audit@Integra.test' }] });
      const gmail = gmailConnected();
      const mailer = new MailerService(gmail as never);
      const warn = vi.spyOn((mailer as unknown as { logger: { warn: (message: string) => void } }).logger, 'warn').mockImplementation(() => undefined);
      const outcome = await settle(mailer.send(mail({ cc: ['manager@integra.test'], bcc: ['audit@integra.test'] })));
      expect(outcome).toEqual({ value: { message_id: accepted.messageId, response_code: 250 } });
      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(gmail.reportSuccess).toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toContain('ma***@integra.test');
      expect(warn.mock.calls[0]![0]).toContain('au***@integra.test');
      expect(warn.mock.calls[0]![0]).not.toContain('manager@');
    });

    it('fails the send when the PIC in `to` is refused, even alongside accepted copies', async () => {
      sendMail.mockResolvedValue({ ...accepted, rejected: ['PIC@integra.test'] });
      const outcome = await settle(new MailerService(gmailConnected() as never).send(mail({ cc: ['manager@integra.test'] })));
      expect((outcome as { error: Error }).error.message).toContain('SMTP 550');
      expect(sendMail).toHaveBeenCalledTimes(1);
    });

    it('masks an address down to two letters and the domain', () => {
      expect(maskAddress('manager@integra.test')).toBe('ma***@integra.test');
      expect(maskAddress('a@integra.test')).toBe('a***@integra.test');
      expect(maskAddress('not-an-address')).toBe('***');
    });

    it('names Gmail as its endpoint and mints Message-IDs on the account domain', async () => {
      const mailer = new MailerService(gmailConnected() as never);
      expect(mailer.endpoint()).toBe('smtp://smtp.gmail.com:465');
      await expect(mailer.messageIdDomain()).resolves.toBe('integra.test');
    });
  });

  describe('the test email from Settings', () => {
    it('goes only to the address typed, never with the forward CC or BCC copies', async () => {
      sendMail.mockResolvedValue(accepted);
      const gmail = gmailConnected();
      const controller = new GmailController(gmail as never, new MailerService(gmail as never), { owns: () => false } as never, { owns: () => false } as never);
      await controller.test({ to: 'someone@integra.test' });
      expect(sendMail).toHaveBeenCalledTimes(1);
      const sent = sendMail.mock.calls[0]![0];
      expect(sent.to).toBe('someone@integra.test');
      expect(sent).not.toHaveProperty('cc');
      expect(sent).not.toHaveProperty('bcc');
    });
  });
});
