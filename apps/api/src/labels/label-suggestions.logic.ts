import { createHash } from 'node:crypto';
import type { MessageCategory } from '@integra/shared';

/**
 * Rule suggestions (docs/MANUAL-LABELING-PLAN.md, Tahap D): grouping approved corrections by their
 * AI -> human pair, picking representative texts, checking drafted wording, and working out exactly
 * what an addition to the category policy would add. Plain functions, no Nest, no database.
 */

export interface SuggestionCorrection {
  id: string;
  message_text: string;
  language: string | null;
  note: string | null;
  created_at: string;
  ai_category: string;
  ai_others_reason: string | null;
  human_category: string;
  human_others_reason: string | null;
  /** The approval embedding, when there is one. */
  vector: number[] | null;
}

export interface SuggestionGroup {
  id: string;
  key: string;
  ai: { category: string; others_reason: string | null };
  human: { category: string; others_reason: string | null };
  /** Newest first. */
  corrections: SuggestionCorrection[];
}

export interface PolicyExample { text: string; language: string; category?: string; why: string }
export interface PolicyDefinition { summary: string; includes: string[]; excludes: string[]; examples: PolicyExample[] }
export interface PolicyDiscriminator { pair: [string, string]; test: string; examples: Array<PolicyExample & { category: string }> }
export interface CategoryPolicyBody { definitions: Record<string, PolicyDefinition>; discriminators: PolicyDiscriminator[] }

/** "SALES|>OTHERS|spam". */
export function groupKey(row: Pick<SuggestionCorrection, 'ai_category' | 'ai_others_reason' | 'human_category' | 'human_others_reason'>): string {
  return `${row.ai_category}|${row.ai_others_reason ?? ''}>${row.human_category}|${row.human_others_reason ?? ''}`;
}

/** A short stable id for a group key, safe in a URL. */
export function suggestionId(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/**
 * The groups worth suggesting: at least `threshold` corrections of the same pair. A pair whose AI
 * and human labels agree is a confirmation of the AI, not something to add, and is left out.
 */
export function groupCorrections(corrections: readonly SuggestionCorrection[], threshold: number): SuggestionGroup[] {
  const groups = new Map<string, SuggestionGroup>();
  for (const correction of corrections) {
    if (correction.ai_category === correction.human_category && (correction.ai_others_reason ?? null) === (correction.human_others_reason ?? null)) continue;
    const key = groupKey(correction);
    const group = groups.get(key) ?? {
      id: suggestionId(key), key,
      ai: { category: correction.ai_category, others_reason: correction.ai_others_reason ?? null },
      human: { category: correction.human_category, others_reason: correction.human_others_reason ?? null },
      corrections: [],
    };
    group.corrections.push(correction);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => ({ ...group, corrections: [...group.corrections].sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id)) }))
    .filter((group) => group.corrections.length >= threshold)
    .sort((a, b) => b.corrections.length - a.corrections.length || a.key.localeCompare(b.key));
}

export function cosine(a: readonly number[], b: readonly number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0; let x = 0; let y = 0;
  for (let i = 0; i < a.length; i += 1) { dot += a[i]! * b[i]!; x += a[i]! ** 2; y += b[i]! ** 2; }
  return x && y ? dot / Math.sqrt(x * y) : 0;
}

/** Lowercase, one space between words, no surrounding punctuation: how two example texts are compared. */
export function normalizeText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').replace(/^[\s"'.,!?;:]+|[\s"'.,!?;:]+$/g, '').trim();
}

export const NEAR_DUPLICATE_SIMILARITY = 0.95;
export const MAX_REPRESENTATIVES = 3;

/**
 * Up to three texts that show the pair in different words: newest first, skipping an empty text and
 * any text that is a near-duplicate (cosine above 0.95, or the same normalized text) of one already
 * picked. When fewer than three are different enough, the rest stay unpicked rather than repeating.
 */
export function pickRepresentatives(corrections: readonly SuggestionCorrection[], max = MAX_REPRESENTATIVES): SuggestionCorrection[] {
  const picked: SuggestionCorrection[] = [];
  for (const correction of corrections) {
    if (picked.length >= max) break;
    const text = normalizeText(correction.message_text);
    if (!text) continue;
    const duplicate = picked.some((other) => normalizeText(other.message_text) === text
      || (correction.vector && other.vector && cosine(correction.vector, other.vector) > NEAR_DUPLICATE_SIMILARITY));
    if (!duplicate) picked.push(correction);
  }
  return picked;
}

export const WORDING_MAX_LENGTH = 200;

/**
 * Drafted wording is plain text on one line: no markup, no list, no quotes around it, at most 200
 * characters. Null when it cannot be made so, which sends the caller to the template.
 */
export function cleanWording(value: unknown, max = WORDING_MAX_LENGTH): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim().replace(/^["'`]+|["'`]+$/g, '').trim();
  if (!text || text.length > max) return null;
  if (/[<>`*_#|[\]{}]/.test(text) || /^[-•\d]+[.)]?\s/.test(text) || /https?:\/\//i.test(text)) return null;
  return text;
}

const reasonText = (label: { category: string; others_reason: string | null }) => `${label.category}${label.others_reason ? ` (${label.others_reason})` : ''}`;

/** The fallback when the model is unavailable or its wording fails cleanWording: built from the staff notes. */
export function templateWording(group: Pick<SuggestionGroup, 'ai' | 'human' | 'corrections'>): { why: string; test: string } {
  const notes = [...new Set(group.corrections.map((correction) => correction.note?.replace(/\s+/g, ' ').trim()).filter((note): note is string => Boolean(note)))];
  const clip = (text: string) => (text.length > WORDING_MAX_LENGTH ? `${text.slice(0, WORDING_MAX_LENGTH - 1)}…` : text);
  const because = notes.length ? `: ${notes.slice(0, 2).join('; ')}` : '';
  return {
    why: clip(`Staff filed messages like this as ${reasonText(group.human)}, not ${reasonText(group.ai)}${because}`.replace(/[<>`*_#|[\]{}]/g, '')),
    test: clip(`Is the message ${reasonText(group.human)} rather than ${reasonText(group.ai)}?${notes[0] ? ` ${notes[0]}` : ''}`.replace(/[<>`*_#|[\]{}]/g, '')),
  };
}

/** What an admin chose to add, after editing. */
export interface SuggestionInput {
  examples: Array<{ correction_id?: string | null; text: string; language: string }>;
  why: string;
  test?: string | null;
}

export interface SuggestionAddition {
  definition: { category: string; examples: PolicyExample[] };
  discriminator: { pair: [string, string]; mode: 'append' | 'create'; test: string; examples: Array<PolicyExample & { category: string }> } | null;
  /** Why the discriminator is left out, when it is. */
  discriminator_note: string | null;
  /** Texts already in the policy (normalized), so not added again. */
  skipped: string[];
  /** The whitelisted editor patch that makes these additions (rule-policy.editable.ts). */
  patch: {
    categories: {
      definitions: Record<string, PolicyDefinition>;
      discriminators?: PolicyDiscriminator[];
    };
  };
}

const samePair = (pair: readonly string[], a: string, b: string) => (pair[0] === a && pair[1] === b) || (pair[0] === b && pair[1] === a);

/**
 * Exactly what adding a suggestion to `policy` would add: examples under the human category's
 * definition and, when the AI and human categories differ, examples on the discriminator for that
 * pair (appended to the one that exists, or a new one, which needs at least two examples). A text
 * already present in the same list, compared normalized, is skipped.
 */
export function buildAddition(policy: CategoryPolicyBody, group: Pick<SuggestionGroup, 'ai' | 'human'>, input: SuggestionInput): SuggestionAddition {
  const human = group.human.category;
  const definition = policy.definitions[human];
  if (!definition) throw new Error(`The policy has no definition for ${human}`);
  const seenInDefinition = new Set(definition.examples.map((example) => normalizeText(example.text)));
  const skipped: string[] = [];
  const definitionExamples: PolicyExample[] = [];
  for (const example of input.examples) {
    const key = normalizeText(example.text);
    if (!key) continue;
    if (seenInDefinition.has(key)) { skipped.push(example.text); continue; }
    seenInDefinition.add(key);
    definitionExamples.push({ text: example.text.trim(), language: example.language, why: input.why.trim() });
  }

  let discriminator: SuggestionAddition['discriminator'] = null;
  let discriminatorNote: string | null = null;
  let discriminators: PolicyDiscriminator[] | undefined;
  if (group.ai.category !== human) {
    const index = policy.discriminators.findIndex((entry) => samePair(entry.pair, group.ai.category, human));
    const existing = index >= 0 ? policy.discriminators[index]! : null;
    const seen = new Set((existing?.examples ?? []).map((example) => normalizeText(example.text)));
    const examples: Array<PolicyExample & { category: string }> = [];
    for (const example of input.examples) {
      const key = normalizeText(example.text);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      examples.push({ text: example.text.trim(), language: example.language, category: human, why: input.why.trim() });
    }
    if (existing) {
      if (examples.length) {
        discriminator = { pair: existing.pair, mode: 'append', test: existing.test, examples };
        discriminators = policy.discriminators.map((entry, at) => (at === index ? { ...entry, examples: [...entry.examples, ...examples] } : entry));
      } else {
        discriminatorNote = `The ${existing.pair.join(' vs ')} discriminator already has these texts.`;
      }
    } else if (!input.test?.trim()) {
      discriminatorNote = `No ${group.ai.category} vs ${human} discriminator exists, and a new one needs a test question.`;
    } else if (examples.length < 2) {
      discriminatorNote = `A new ${group.ai.category} vs ${human} discriminator needs at least two examples.`;
    } else {
      const pair: [string, string] = [group.ai.category, human];
      discriminator = { pair, mode: 'create', test: input.test.trim(), examples };
      discriminators = [...policy.discriminators, { pair, test: input.test.trim(), examples }];
    }
  }

  return {
    definition: { category: human, examples: definitionExamples },
    discriminator,
    discriminator_note: discriminatorNote,
    skipped,
    patch: {
      categories: {
        definitions: definitionExamples.length
          ? { [human]: { summary: definition.summary, includes: [...definition.includes], excludes: [...definition.excludes], examples: [...definition.examples, ...definitionExamples] } }
          : {},
        ...(discriminators ? { discriminators: discriminators as Array<PolicyDiscriminator & { pair: [MessageCategory, MessageCategory] }> } : {}),
      },
    },
  };
}

/** Whether an addition adds anything at all. */
export function addsSomething(addition: SuggestionAddition): boolean {
  return addition.definition.examples.length > 0 || Boolean(addition.discriminator);
}

/** The vector of `embedding::text` ("[0.1,0.2]"), or null. */
export function parseVector(text: string | null | undefined): number[] | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) && parsed.every((value) => typeof value === 'number') ? parsed as number[] : null;
  } catch {
    return null;
  }
}
