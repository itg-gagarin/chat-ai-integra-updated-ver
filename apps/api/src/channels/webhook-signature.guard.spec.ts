import { createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { WebhookSignatureGuard } from './webhook-signature.guard';

const secret = 'unit-test-webhook-secret';

function context(rawBody: Buffer, headers: Record<string, string>) {
  return {
    switchToHttp: () => ({ getRequest: () => ({ rawBody, headers }) }),
  } as never;
}

function signature(rawBody: Buffer) {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

describe('WebhookSignatureGuard', () => {
  const guard = new WebhookSignatureGuard(new ConfigService({
    WA_WEBHOOK_SECRET: secret,
  }));

  it('accepts a valid signature calculated from the raw request body', () => {
    const rawBody = Buffer.from('{"event":"message","body":"Halo"}');
    expect(guard.canActivate(context(rawBody, {
      'content-type': 'application/json',
      'x-webhook-event': 'message.received',
      'x-webhook-signature': signature(rawBody),
    }))).toBe(true);
  });

  it('rejects a signature if the raw body was modified', () => {
    const signedBody = Buffer.from('{"body":"Halo"}');
    const receivedBody = Buffer.from('{"body":"Diubah"}');
    expect(() => guard.canActivate(context(receivedBody, {
      'content-type': 'application/json',
      'x-webhook-signature': signature(signedBody),
    }))).toThrow('Invalid webhook signature');
  });

  it('rejects a request without a signature', () => {
    const rawBody = Buffer.from('{}');
    expect(() => guard.canActivate(context(rawBody, {
      'content-type': 'application/json',
    }))).toThrow('Missing webhook signature');
  });

  it('rejects the old sha256-prefixed signature format', () => {
    const rawBody = Buffer.from('{}');
    expect(() => guard.canActivate(context(rawBody, {
      'content-type': 'application/json',
      'x-webhook-signature': `sha256=${signature(rawBody)}`,
    }))).toThrow('Invalid webhook signature format');
  });
});
