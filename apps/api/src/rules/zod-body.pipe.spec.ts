import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EditablePolicySchema } from './rule-policy.editable';
import { ZodBody } from './zod-body.pipe';

const SaveDraftSchema = z.object({
  note: z.string().trim().max(500).optional(),
  policy: EditablePolicySchema,
});

const reject = (pipe: ZodBody<z.ZodTypeAny>, value: unknown) => {
  try {
    pipe.transform(value);
  } catch (error) {
    if (error instanceof BadRequestException) return error.getResponse() as { statusCode: number; message: string; issues: Array<{ document: string; path: string; message: string }> };
    throw error;
  }
  throw new Error('expected the body to be rejected');
};

describe('ZodBody', () => {
  it('passes a valid body through, with defaults applied', () => {
    const pipe = new ZodBody(z.object({ note: z.string().default('') }));
    expect(pipe.transform({})).toEqual({ note: '' });
    expect(pipe.transform({ note: 'halo' })).toEqual({ note: 'halo' });
  });

  it('treats a missing body as an empty object rather than throwing on undefined', () => {
    expect(new ZodBody(z.object({ note: z.string().optional() })).transform(undefined)).toEqual({});
  });

  it('answers a malformed body with 400, not the 500 a bare ZodError would produce', () => {
    const response = reject(new ZodBody(SaveDraftSchema), { policy: 'not an object' });
    expect(response.statusCode).toBe(400);
    expect(response.issues[0]).toMatchObject({ document: 'request', path: 'policy' });
  });

  it('reports a bad policy field against its own document, so the editor can highlight it', () => {
    const response = reject(new ZodBody(SaveDraftSchema), {
      policy: { response_policy: { categories: { SALES: { messages: { id: '   ' } } } } },
    });
    expect(response.issues[0]).toMatchObject({
      document: 'response_policy',
      path: 'response_policy.categories.SALES.messages.id',
    });
  });

  it('reports a routing target that is not a category code', () => {
    const response = reject(new ZodBody(SaveDraftSchema), { policy: { routing: { pic_category: { SALES: 'not a code' } } } });
    expect(response.issues[0]!.document).toBe('routing');
    expect(response.issues[0]!.path).toContain('routing.pic_category.SALES');
  });

  it('names every offending field, not just the first', () => {
    const response = reject(new ZodBody(SaveDraftSchema), {
      policy: { response_policy: { limits: { max_sentences: 0, max_characters: 5 } } },
    });
    expect(response.issues).toHaveLength(2);
    expect(response.issues.map((issue) => issue.path)).toEqual([
      'response_policy.limits.max_sentences',
      'response_policy.limits.max_characters',
    ]);
  });

  it('puts the same detail in the message, for a client that only reads that', () => {
    const response = reject(new ZodBody(SaveDraftSchema), { policy: { fallback: { others_auto_ack: 'yes' } } });
    expect(response.message).toMatch(/^Permintaan tidak valid: fallback.others_auto_ack /);
  });
});
