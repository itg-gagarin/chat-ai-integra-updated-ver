import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { ID } from './id.ts';
import { fill, t, translate } from './t.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Passed to `t()` as a value rather than written in the call, so the scan below cannot see them. */
const FROM_VALUES = ['high', 'medium', 'low', 'unknown', 'conversation', 'conversations', 'messages', 'message',
  'confidential conversation', 'confidential conversations', 'example', 'examples', 'Customer', 'Assistant', 'System', 'Agent'];

/** Text that is the same in both languages, or belongs to code rather than to a reader. */
const NOT_COPY = new Set(['AI ITG', 'WA Assistant', 'WhatsApp', 'Email', 'EN', 'ID', 'OTHERS', 'ms', 'English', 'Bahasa Indonesia', 'AI', 'PICs',
  'ALERTS_ENABLED=true', 'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_OAUTH_REDIRECT_URI',
  'Budi Santoso', 'Rina Sales', 'Sales Support Team', 'alamat pengiriman', 'the delivery address']);
const COPY_ATTRIBUTES = new Set(['label', 'title', 'placeholder', 'aria-label', 'body', 'caption', 'hint', 'description', 'alt', 'confirmLabel', 'suffix']);

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file) && !file.startsWith('i18n')).map((file) => join(SRC, file));

const used = new Set<string>(FROM_VALUES);
const untranslated: string[] = [];
for (const file of files) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const report = (node: ts.Node, text: string) => {
    // Codes, acronyms, entities, addresses and sample numbers are the same in every language.
    if (!/\p{Ll}{2}/u.test(text.replace(/&\w+;|\S+@\S+|https?:\S+|\S+\.co\.id|\d+x+/g, '')) || NOT_COPY.has(text.trim())) return;
    untranslated.push(`${relative(SRC, file)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${text.trim()}`);
  };
  const literals = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) used.add(node.text);
    else if (ts.isConditionalExpression(node)) { literals(node.whenTrue); literals(node.whenFalse); }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText() === 't' && node.arguments[0]) literals(node.arguments[0]);
    if (ts.isJsxText(node)) report(node, node.text);
    if (ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer) && COPY_ATTRIBUTES.has(node.name.getText())) report(node, node.initializer.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
}
const places = (text: string) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();

describe('dashboard language', () => {
  it('answers in English where nothing was chosen', () => {
    assert.equal(t('Save draft'), 'Save draft');
    assert.equal(t('{0} of {1}', 2, 5), '2 of 5');
  });

  it('answers in Indonesian, and in English for a sentence without a translation', () => {
    assert.equal(translate('id', 'Save draft'), 'Simpan draf');
    assert.equal(translate('id', '{0} of {1}', [2, 5]), '2 dari 5');
    assert.equal(translate('id', 'Not in the list'), 'Not in the list');
    assert.equal(translate('id', 'constructor'), 'constructor');
  });

  it('keeps a value that looks like a place as it is', () => {
    assert.equal(fill('{0} and {1}', ['{1}', 'b']), '{1} and b');
    assert.equal(fill('{0} {2}', ['a']), 'a {2}');
  });

  it('has an Indonesian line for every sentence', () => {
    assert.deepEqual([...used].filter((text) => /\p{L}{2}/u.test(text) && !(text in ID)), []);
  });

  it('has no line that nothing uses', () => {
    assert.deepEqual(Object.keys(ID).filter((text) => !used.has(text)), []);
  });

  it('never invents a value, and leaves out only an English plural', () => {
    for (const [english, indonesian] of Object.entries(ID)) {
      const missing = places(english).filter((place) => !places(indonesian).includes(place));
      assert.deepEqual(places(indonesian).filter((place) => !places(english).includes(place)), [], english);
      for (const place of missing) assert.match(english, new RegExp(`[a-z]\\{${place[1]}\\}`), english);
    }
  });

  it('leaves no text on a screen outside t()', () => {
    assert.deepEqual(untranslated, []);
  });
});
