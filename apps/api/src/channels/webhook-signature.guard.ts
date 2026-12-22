import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

interface WebhookRequest {
  headers: Record<string, string | string[] | undefined>;
  rawBody?: Buffer;
}

@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<WebhookRequest>();
    const contentType = this.header(request, 'content-type');
    if (!contentType?.toLowerCase().startsWith('application/json')) {
      throw new UnsupportedMediaTypeException('Webhook Content-Type must be application/json');
    }

    const secret = this.config.get<string>('WA_WEBHOOK_SECRET') ?? '';
    if (!secret) throw new ServiceUnavailableException('WA_WEBHOOK_SECRET is not configured');

    const signatureHeader = this.header(request, 'x-webhook-signature');
    if (!signatureHeader) {
      throw new UnauthorizedException('Missing webhook signature');
    }
    if (!request.rawBody) {
      throw new UnauthorizedException('Webhook raw body is required');
    }

    if (!/^[a-f0-9]{64}$/i.test(signatureHeader)) {
      throw new UnauthorizedException('Invalid webhook signature format');
    }

    const expected = createHmac('sha256', secret)
      .update(request.rawBody)
      .digest();
    const received = Buffer.from(signatureHeader, 'hex');
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }
    return true;
  }

  private header(request: WebhookRequest, name: string): string | undefined {
    const value = request.headers[name];
    return Array.isArray(value) ? value[0] : value;
  }
}
