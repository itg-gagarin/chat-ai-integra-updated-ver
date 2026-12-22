import { Injectable } from '@nestjs/common';

export interface OutputValidationOptions {
  maxLength?: number;
  /** The language the reply must be written in. `zh` is checked for Han script, not routed to English. */
  expectedLanguage?: 'id' | 'en' | 'zh';
  /** A URL the reply must reproduce verbatim, e.g. the career link every JOB reply has to carry. */
  requiredLink?: string;
}

export interface OutputValidationResult {
  text: string;
  valid: boolean;
  errors: string[];
  warnings: string[];
}

const DEFAULT_MAX_LENGTH = 480;

/**
 * Em and en dashes read as machine-written on WhatsApp, where people type hyphens or start a new
 * sentence. Normalised rather than rejected: the reply is otherwise fine, and a comma carries the
 * same pause.
 */
const DASH_AS_PUNCTUATION = /\s*[—–]\s*/g;

/**
 * Telling an angry customer their message was unclear, or asking them to send it again, is the
 * fastest way to lose them: they already wrote it once. The reply is rejected and the approved
 * template goes out instead.
 */
const ASKS_TO_RESEND = [
  /(?:kurang|tidak|belum)\s+(?:jelas|lengkap)[^.!?]{0,60}(?:kirim|tulis|sampaikan)\s+(?:ulang|kembali|lagi)/i,
  /(?:mohon|tolong|silakan)[^.!?]{0,30}(?:kirim|tulis|ketik|sampaikan)\s+(?:ulang|kembali|lagi)/i,
  /(?:message|question|request)[^.!?]{0,40}(?:unclear|not clear|hard to understand)/i,
  /(?:please|could you)[^.!?]{0,30}(?:resend|send .{0,15}again|repeat|rephrase|clarify)/i,
  /(?:重新|再次?)\s*(?:发送|发一次|说明)/,
];

@Injectable()
export class OutputValidatorService {
  /** Cleans an auto-reply and reports whether it is fit to send. */
  process(text: string, options: OutputValidationOptions = {}): OutputValidationResult {
    const warnings: string[] = [];
    let output = (text ?? '').trim();

    const extracted = this.extractMessageFromJson(output);
    if (extracted !== null) {
      output = extracted;
      warnings.push('json_wrapper_removed');
    }
    output = output
      .replace(/^```(?:json|text|markdown)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    // A plain includes(), not DASH_AS_PUNCTUATION.test(): a global regex carries lastIndex
    // between calls, so testing with it would skip dashes on every other message.
    if (output.includes('—') || output.includes('–')) {
      output = output
        .replace(DASH_AS_PUNCTUATION, ', ')
        .replace(/,\s*,/g, ',')
        .replace(/\s+,/g, ',')
        .replace(/,\s*([.!?])/g, '$1')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
      warnings.push('em_dash_normalized');
    }

    const maxLength = options.maxLength ?? Number(process.env.MAX_RESPONSE_LENGTH ?? DEFAULT_MAX_LENGTH);
    if (output.length > maxLength) {
      output = this.truncate(output, maxLength);
      warnings.push('response_truncated');
    }

    return { text: output, ...this.validate(output, { ...options, maxLength }), warnings };
  }

  validate(text: string, options: OutputValidationOptions = {}): { valid: boolean; errors: string[] } {
    const errors: string[] = [];
    const maxLength = options.maxLength ?? Number(process.env.MAX_RESPONSE_LENGTH ?? DEFAULT_MAX_LENGTH);
    if (!text.trim()) errors.push('empty_response');
    if (/^\s*(?:null|undefined|n\/a)\s*$/i.test(text)) errors.push('abnormal_response');
    if (/^\s*[[{][\s\S]*[\]}]\s*$/.test(text)) errors.push('accidental_json');
    if (/\[[^\]]*\]/.test(text)) errors.push('placeholder_text');
    if (text.length > maxLength) errors.push('response_too_long');
    if (options.expectedLanguage && this.hasLanguageMismatch(text, options.expectedLanguage)) errors.push('unexpected_response_language');
    // A mangled or dropped URL is worse than a rejected reply: the approved template carries it.
    if (options.requiredLink && !text.includes(options.requiredLink)) errors.push('missing_required_link');
    if (ASKS_TO_RESEND.some((pattern) => pattern.test(text))) errors.push('asks_sender_to_resend');
    return { valid: errors.length === 0, errors };
  }

  /**
   * A Chinese reply must actually be written in Chinese. The old pipeline answered `zh` in
   * English by design; here that is a validation failure, not a policy.
   */
  private hasLanguageMismatch(text: string, expectedLanguage: 'id' | 'en' | 'zh'): boolean {
    const letters = text.replace(/[^\p{L}]/gu, '');
    if (letters.length <= 8) return false;
    const han = /\p{Script=Han}/u.test(text);
    if (expectedLanguage === 'zh') return !han;
    // An id/en reply carrying Han script means the model answered in the wrong language.
    if (han) return true;
    const english = text.match(/\b(?:the|your|we|will|team|message|received|contact|thank|you|our|and|has|been|forwarded|directly|follow)\b/giu)?.length ?? 0;
    const indonesian = text.match(/\b(?:yang|dan|di|ke|dari|saya|kami|anda|untuk|sudah|akan|terima|kasih|pesan|tim|kami|langsung|menghubungi|diteruskan)\b/giu)?.length ?? 0;
    if (expectedLanguage === 'id') return english >= 3 && english > indonesian * 2;
    return indonesian >= 3 && indonesian > english * 2;
  }

  private extractMessageFromJson(text: string): string | null {
    if (!/^\s*\{[\s\S]*\}\s*$/.test(text)) return null;
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const value = parsed.answer ?? parsed.message ?? parsed.text ?? parsed.response;
      return typeof value === 'string' ? value.trim() : null;
    } catch { return null; }
  }

  private truncate(text: string, maxLength: number): string {
    const slice = text.slice(0, Math.max(1, maxLength - 1));
    const boundary = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('? '), slice.lastIndexOf('! '), slice.lastIndexOf('\n'), slice.lastIndexOf('。'));
    const clipped = boundary > maxLength * 0.55 ? slice.slice(0, boundary + 1) : slice;
    return `${clipped.trimEnd()}…`;
  }
}
