import { BadRequestException, Injectable, type PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import type { RuleValidationIssue } from './rule-source-adapter.service';

/**
 * Turns a schema mismatch in a request body into a 400 that names the offending fields.
 *
 * Without it a `ZodError` thrown inside a handler escapes as a 500, which tells the person at the
 * keyboard that the server broke when in fact their input did. The issues come back in the same
 * `{ document, path, message }` shape the policy validator uses, so the dashboard renders both
 * kinds of rejection through one code path and can highlight the exact input either way.
 */
@Injectable()
export class ZodBody<S extends z.ZodTypeAny> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.output<S> {
    const result = this.schema.safeParse(value ?? {});
    if (result.success) return result.data as z.output<S>;

    const issues = result.error.issues.map((issue): RuleValidationIssue => {
      const path = issue.path.map(String);
      // `policy.response_policy.categories.SALES.messages.id` is reported against the
      // response_policy document, so it lands on the same input the editor is looking at.
      const [root, document, ...rest] = path;
      return root === 'policy' && document
        ? { document, path: [document, ...rest].join('.'), message: issue.message }
        : { document: 'request', path: path.join('.'), message: issue.message };
    });

    throw new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      message: `Permintaan tidak valid: ${issues.map((issue) => `${issue.path || '<root>'} ${issue.message}`).join('; ')}`,
      issues,
    });
  }
}
