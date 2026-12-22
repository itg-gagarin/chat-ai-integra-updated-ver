import { Injectable } from '@nestjs/common';
import { resolveForwardChain, type ForwardMessage } from './pic-forwarding.service';
import { PicRegistryService, type PicContactRecord } from './pic-registry.service';

/** Who would receive a forward, and whether anybody could. */
export interface ForwardPreview {
  /** Same shape as a delivery outcome, so the shared deliveryStatus() reads it: SENT or UNROUTED. */
  sent: boolean;
  unrouted: boolean;
  /** The first PIC in the chain: the one a healthy mailbox delivers to. */
  pic: PicContactRecord | null;
  desks: string[];
  error: string | null;
  /** The category stops at its own desk, so an unrouted message raises an alert. */
  confidential: boolean;
}

/**
 * The forward chain without the forward: reads the PIC registry and answers who would receive the
 * message by email. It holds no mailer and writes nothing, which is why the playground simulation
 * depends on this rather than on PicForwardingService.
 *
 * Delivery is assumed to succeed, as the simulation assumes for every send: the first PIC in the
 * chain is the one a working mailbox reaches. The chain itself is the real one (resolveForwardChain).
 */
@Injectable()
export class PicForwardPreviewService {
  constructor(private readonly registry: PicRegistryService) {}

  async preview(message: Pick<ForwardMessage, 'routing_key' | 'category' | 'preferred_pic_id'>): Promise<ForwardPreview> {
    const { chain, desks, error, confidential } = await resolveForwardChain(this.registry, message);
    const pic = chain[0] ?? null;
    return { sent: Boolean(pic), unrouted: !pic, pic, desks, error: pic ? null : error, confidential };
  }
}
