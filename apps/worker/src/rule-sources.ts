import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { parse } from 'yaml';
import { isSupportedRuleDocument } from '@integra/shared';

/**
 * The worker's boot gate for `rule/`.
 *
 * Kept in its own module rather than in `main.ts` because importing `main.ts` starts the worker —
 * it opens a Redis connection and registers queue consumers at module load. A boot check that can
 * only be exercised by booting is a boot check that never gets tested, which is how the
 * `product-routing.yaml` regression reached production.
 */

export interface ValidatedRuleSource { file: string; sha256: string; }

/** Every `.yaml`/`.yml` under a directory, recursively. Missing directory yields no files. */
export async function findRuleFiles(root: string): Promise<string[]> {
  const walk = async (directory: string): Promise<string[]> => (await readdir(directory, { withFileTypes: true })).reduce<Promise<string[]>>(async (pending, entry) => {
    const files = await pending; const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return [...files, ...await walk(path)];
    return ['.yaml', '.yml'].includes(extname(entry.name)) ? [...files, path] : files;
  }, Promise.resolve([]));
  return walk(root).catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? [] : Promise.reject(error)));
}

/**
 * Refuses to let the worker start on a rule set this build does not understand.
 *
 * It deliberately checks only the shape — is this a versioned document naming a root we know? —
 * and leaves real schema validation to the API, which owns the schemas. The list of known roots
 * comes from `@integra/shared`; a second hand-maintained copy lived here once and went stale when
 * `product-routing.yaml` was added, taking the message queues down with it.
 *
 * Fail-closed by design: an unrecognised root throws, and the process exits before any queue opens.
 */
export async function validateRuleSources(options: { rulesDir?: string; required?: boolean } = {}): Promise<ValidatedRuleSource[]> {
  const root = resolve(options.rulesDir ?? process.env.RULES_DIR ?? '../../rule');
  const required = options.required ?? process.env.RULES_REQUIRED !== 'false';
  const files = await findRuleFiles(root);
  if (!files.length && required) throw new Error(`No YAML rules found in ${root}`);

  const validated: ValidatedRuleSource[] = [];
  for (const path of files) {
    const raw = await readFile(path, 'utf8');
    const document = parse(raw) as unknown;
    if (!isSupportedRuleDocument(document)) throw new Error(`Unsupported rule schema in ${path}`);
    validated.push({ file: path, sha256: createHash('sha256').update(raw).digest('hex') });
  }
  return validated;
}
