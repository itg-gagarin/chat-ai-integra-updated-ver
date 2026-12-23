/**
 * The dashboard's two languages. English is the source text in the code; Indonesian is looked up in
 * `id.ts`. `t('Save draft')` returns the English sentence, or its Indonesian version when the person
 * picked Bahasa Indonesia. Plain TypeScript, so helpers tested under Node can use it; there is no
 * stored choice there, so they always answer in English.
 *
 * The language is read once when the app loads and changing it reloads the page, which is why `t()`
 * may also be used for constants outside a component.
 *
 * Only our own copy goes through `t()`. Customer and bot messages, category codes, team names,
 * policy texts and API messages stay as the server sent them.
 */
import { ID } from './id.ts';

export type UiLanguage = 'en' | 'id';

const STORAGE_KEY = 'integra_language';

/** Storage can be missing or throw (private windows, blocked site data); the dashboard is then English. */
function readStoredLanguage(): UiLanguage {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'id' ? 'id' : 'en';
  } catch {
    return 'en';
  }
}

export const uiLanguage: UiLanguage = readStoredLanguage();

if (typeof document !== 'undefined') document.documentElement.lang = uiLanguage;

/**
 * Keeps the choice in this browser and reloads, so every text on the page is read again. The choice
 * is stored only as the page goes: with unsaved work the browser asks first, and somebody who
 * stays (and so clicks or types here again) keeps the language they had.
 */
export function setUiLanguage(language: UiLanguage) {
  const settled = new AbortController();
  window.addEventListener('pagehide', () => {
    try {
      localStorage.setItem(STORAGE_KEY, language);
    } catch {
      // Not kept; the page comes back in English.
    }
  }, { signal: settled.signal });
  for (const event of ['pointerdown', 'keydown'] as const) {
    window.addEventListener(event, () => settled.abort(), { signal: settled.signal, capture: true });
  }
  window.location.reload();
}

/** Puts values into the `{0}`, `{1}` places of a sentence. */
export function fill(text: string, values: readonly unknown[]): string {
  return values.length ? text.replace(/\{(\d+)\}/g, (place, index) => (Number(index) < values.length ? String(values[Number(index)]) : place)) : text;
}

/** `text` in a given language; a sentence without a translation stays English. */
export function translate(language: UiLanguage, text: string, values: readonly unknown[] = []): string {
  return fill(language === 'id' ? (Object.hasOwn(ID, text) ? ID[text]! : text) : text, values);
}

/** Our copy in the language this person chose. Values go in as `{0}`, `{1}`: `t('{0} messages', count)`. */
export function t(text: string, ...values: unknown[]): string {
  return translate(uiLanguage, text, values);
}
