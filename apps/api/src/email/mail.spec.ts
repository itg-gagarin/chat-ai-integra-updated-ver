import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EMAIL_PROMPT_PHRASES, emailReplyText, firstName, promptForEmail, replySubject, textToHtml, withQuote } from './email-text';
import { DEFAULT_EMAIL_LEVELS, emailPermission, normalizeDomain, parseEmailSetting, permittedPlan, replyStop } from './email-policy';
import { MAILBOX, STAFF, file, gmail } from './mail-fixtures';
import { bareSubject, decodeHeader, htmlToText, parseAddresses, parseGmailMessage } from './mail-message';
import { MAX_NEWEST_CHARS, splitMail } from './mail-split';
import { mailVerdict, senderOf } from './mail-verdict';
import { defaultStaffDomains } from './staff-domains';

const verdict = (input: Parameters<typeof gmail>[0], known_thread = false) => mailVerdict(parseGmailMessage(gmail(input)), {
  mailbox: MAILBOX, own_addresses: ['forward@integra.test'], staff_domains: STAFF, known_thread,
});

describe('reading a mail', () => {
  it('reads sender, subject, ids and the plain text', () => {
    const mail = parseGmailMessage(gmail({ headers: { References: '<a@x> <b@x>', 'Reply-To': 'sales@maju.test' }, html: '<b>lain</b>', text: 'Halo\r\n\r\n\r\n\r\nApa kabar ' }));
    expect(mail).toMatchObject({
      from: { address: 'budi@maju.test', name: 'Budi Santoso' }, subject: 'Penawaran pintu', message_id: '<m1@maju.test>',
      references: ['<a@x>', '<b@x>'], reply_to: { address: 'sales@maju.test' }, text: 'Halo\n\nApa kabar',
    });
  });

  it('falls back to the HTML body, without its markup, styles or hidden parts', () => {
    const mail = parseGmailMessage(gmail({ html: '<style>p{color:red}</style><p>Harga &amp; stok?</p><!-- x --><ul><li>Pintu</li><li>Kusen</li></ul>' }));
    expect(mail.text).toBe('Harga & stok?\n\n- Pintu\n\n- Kusen');
    expect(htmlToText('&#8364;5 &#x4F60; &bogus;')).toBe('€5 你 &bogus;');
  });

  it('lists files, documents first, and leaves out signature logos and calendar parts', () => {
    const mail = parseGmailMessage(gmail({
      files: [
        file('1', 'logo.png', 'image/png', 9_000, { 'Content-ID': '<logo>', 'Content-Disposition': 'inline; filename=logo.png' }),
        file('2', 'foto.jpg', 'image/jpeg', 400_000), file('3', 'spek.pdf', 'application/pdf'), file('4', 'invite.ics', 'text/calendar'),
      ],
    }));
    expect(mail.files.map((entry) => [entry.part_id, entry.type])).toEqual([['3', 'document'], ['2', 'image']]);
  });

  it('parses names with commas, encoded words and bare addresses, and drops what is no address', () => {
    expect(parseAddresses('"Santoso, Budi" <Budi@Maju.test>, sari@x.test, undisclosed-recipients:;')).toEqual([
      { address: 'budi@maju.test', name: 'Santoso, Budi' }, { address: 'sari@x.test', name: null },
    ]);
    expect(decodeHeader('=?utf-8?B?5L2g5aW9?= =?utf-8?Q?_Budi_=26_Co?=')).toBe('你好 Budi & Co');
  });

  it('strips reply prefixes in several languages', () => {
    for (const subject of ['Re: Fwd: Harga pintu', 'BLS: Harga pintu', '回复：Harga pintu', 'RE[2]: Harga pintu']) expect(bareSubject(subject)).toBe('Harga pintu');
    expect(bareSubject('Regarding doors')).toBe('Regarding doors');
  });
});

describe('separating the newest text', () => {
  it('folds the history under "Original message" even when that quotes an older mail in turn', () => {
    const text = 'Hello Diana,\n\nThank you.\n\n---------- Original message ----------\nFrom: Diana <d@x.test>\nDate: 1 Dec 2026\n\nAny news?\n\nOn Mon, 1 Dec 2026, Integra <i@integra.test> wrote:\n> Hello\n\nregards';
    expect(splitMail(text).newest).toBe('Hello Diana,\n\nThank you.');
  });

  const cases: Array<[string, string]> = [
    ['Gmail', 'On Mon, 1 Dec 2026 at 10:00, Integra <info@integra.test> wrote:\n> Halo'],
    ['Gmail, folded', 'On Mon, 1 Dec 2026 at 10:00, Integra Group Indonesia\n<info@integra.test> wrote:\n\n> Halo'],
    ['Gmail in Indonesian', 'Pada tanggal Sen, 1 Des 2026 10.00, Integra <info@integra.test> menulis:\n> Halo'],
    ['Gmail in Chinese', '于2026年12月1日 Integra <info@integra.test> 写道：\n> 您好'],
    ['Outlook', 'From: Integra <info@integra.test>\nSent: Monday, 1 December 2026\nTo: Budi\nSubject: Harga\n\nHalo'],
    ['Outlook with a rule', '________________________________\nFrom: Integra <info@integra.test>\nSent: Monday\nSubject: Harga\n\nHalo'],
    ['old Outlook', '-----Original Message-----\nFrom: Integra\nHalo'],
  ];
  it.each(cases)('cuts %s history', (_name, history) => {
    expect(splitMail(`Jadi 500 unit ya.\n\n${history}`)).toEqual({ newest: 'Jadi 500 unit ya.', rest: history });
  });

  it('moves the signature out, but keeps a message that is nothing else', () => {
    expect(splitMail('Berapa harganya?\n\n-- \nBudi\nPT Maju').newest).toBe('Berapa harganya?');
    expect(splitMail('Berapa harganya?\n\nSent from my iPhone').newest).toBe('Berapa harganya?');
    expect(splitMail('-- \nBudi').newest).toBe('-- \nBudi');
  });

  it('keeps everything when the split is not certain', () => {
    const inline = 'On Mon, 1 Dec 2026, Integra <i@x.test> wrote:\n> Berapa unit?\n500\n> Ukuran?\n90x210';
    const below = 'On Mon, 1 Dec 2026, Integra <i@x.test> wrote:\n> Berapa unit?\n\n500 unit, terima kasih';
    const forwarded = 'Tolong dibantu.\n\n---------- Forwarded message ---------\nFrom: Sari <s@x.test>\nDate: Mon\nSubject: Pintu\n\nButuh 20 pintu';
    const history = 'On Mon, 1 Dec 2026, Integra <i@x.test> wrote:\n> Halo';
    for (const text of [inline, `Jawaban di bawah.\n\n${inline}`, below, forwarded, history]) expect(splitMail(text)).toEqual({ newest: text, rest: null });
  });

  it('does not take ordinary sentences for history', () => {
    for (const text of ['On Monday we need 20 doors.\nPlease quote.', 'From: Surabaya\nQuantity: 20 doors', 'Harga\n____________________\n20 pintu']) {
      expect(splitMail(text)).toEqual({ newest: text, rest: null });
    }
  });

  it('caps a very long mail without losing the rest', () => {
    const { newest, rest } = splitMail('a'.repeat(MAX_NEWEST_CHARS + 100));
    expect(newest).toHaveLength(MAX_NEWEST_CHARS + 1);
    expect(rest).toHaveLength(100);
  });

  it('reads a hostile mail in reasonable time', () => {
    // Each of these once took seconds with a careless pattern; together they must stay well under one mail's budget.
    const started = performance.now();
    splitMail(' '.repeat(200_000)); parseGmailMessage(gmail({ text: `${' '.repeat(200_000)}x` }));
    splitMail('On 1 '.repeat(20_000)); splitMail('>\n'.repeat(50_000)); splitMail(`${'On 1\n'.repeat(50_000)}`);
    htmlToText('<'.repeat(200_000)); htmlToText('<style '.repeat(30_000)); htmlToText('<!--'.repeat(60_000));
    parseAddresses('"<,'.repeat(50_000)); decodeHeader('=?a?b?'.repeat(20_000));
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});

describe('what a mail is', () => {
  it('takes a person writing to the mailbox for a customer', () => {
    expect(verdict({})).toEqual({ kind: 'customer' });
    expect(verdict({ headers: { 'Auto-Submitted': 'no' } })).toEqual({ kind: 'customer' });
    expect(verdict({ to: 'lain@x.test', cc: MAILBOX })).toEqual({ kind: 'customer' });
  });

  const ignored: Array<[string, Parameters<typeof gmail>[0], string]> = [
    ['an out-of-office answer', { headers: { 'Auto-Submitted': 'auto-replied' } }, 'automatic'],
    ['an old-style autoreply', { headers: { 'X-Autoreply': 'yes' } }, 'automatic'],
    ['a bounce', { from: 'Mail Delivery <mailer-daemon@google.test>' }, 'bounce'],
    ['a bounce by its empty return path', { headers: { 'Return-Path': '<>' } }, 'bounce'],
    ['a newsletter', { headers: { 'List-Unsubscribe': '<mailto:x@y.test>' } }, 'mailing_list'],
    ['a mailing list', { headers: { 'List-Id': 'News <news.shop.test>' } }, 'mailing_list'],
    ['bulk mail', { headers: { Precedence: 'bulk' } }, 'mailing_list'],
    ['a no-reply sender', { from: 'Bank <no-reply@bank.test>' }, 'no_reply'],
    ['a notification sender', { from: 'notifications@app.test' }, 'no_reply'],
    ['spam', { labels: ['SPAM'] }, 'spam'],
    ['a draft', { from: MAILBOX, labels: ['DRAFT'] }, 'draft'],
    ['a colleague writing in', { from: 'sari@integra.test' }, 'staff'],
    ['a colleague on a subdomain', { from: 'sari@hr.integra.test' }, 'staff'],
    ['a forward the platform sent', { from: 'forward@integra.test', to: 'sari@integra.test' }, 'own_mail'],
    ['a forward from the mailbox itself, when one account does both', { from: MAILBOX, to: 'sari@integra.test', labels: ['SENT'], headers: { 'X-Integra-Assistant': '1' } }, 'own_mail'],
    ['the same forward without the mark, to a PIC outside the company', { from: MAILBOX, to: 'sari@mail.test', headers: { 'Message-ID': '<forward-1@integra.test>' } }, 'own_mail'],
    ['an answer the platform sent', { from: MAILBOX, to: 'budi@maju.test', labels: ['SENT'], headers: { 'X-Integra-Assistant': '1' } }, 'own_mail'],
    ['its own answer even without the mark', { from: MAILBOX, to: 'budi@maju.test', headers: { 'Message-ID': '<integra-reply-1@integra.test>' } }, 'own_mail'],
    ['a mail to a colleague with the mailbox in copy', { to: 'sari@integra.test', cc: MAILBOX }, 'only_copied'],
    ['a mail without a sender', { from: 'undisclosed' }, 'no_sender'],
  ];
  it.each(ignored)('leaves %s alone', (_name, input, reason) => { expect(verdict(input)).toEqual({ kind: 'ignore', reason }); });

  it('keeps following a conversation it is in, even when only in copy', () => {
    expect(verdict({ to: 'sari@integra.test', cc: MAILBOX }, true)).toEqual({ kind: 'customer' });
  });

  it('recognises staff answering a customer from Gmail or their own inbox', () => {
    expect(verdict({ from: MAILBOX, to: 'budi@maju.test', labels: ['SENT'] })).toEqual({ kind: 'staff_reply', customers: ['budi@maju.test'] });
    expect(verdict({ from: 'sari@integra.test', to: 'budi@maju.test', cc: MAILBOX })).toEqual({ kind: 'staff_reply', customers: ['budi@maju.test'] });
  });

  it('does not take customers for a mailing list when a company Google Group delivers to the mailbox', () => {
    const headers = { 'List-Id': '<info.integra.test>', Precedence: 'list' };
    expect(verdict({ headers })).toEqual({ kind: 'customer' });
    const rewritten = { from: `"'Budi' via Info" <info-group@integra.test>`, headers: { ...headers, 'X-Original-Sender': 'budi@maju.test' } };
    expect(verdict(rewritten)).toEqual({ kind: 'customer' });
    expect(senderOf(parseGmailMessage(gmail(rewritten)), STAFF)).toEqual({ address: 'budi@maju.test', name: 'Budi' });
  });

  it('never takes a public mail provider for the staff domain', () => {
    expect(defaultStaffDomains(['integra.furniture@gmail.com', 'info@integra.test', null, 'x@integra.test'])).toEqual(['integra.test']);
  });
});

describe('what email may send', () => {
  const base = { mode: 'live', testing: false, level: 'reply', stop: null } as const;
  it('sends nothing unless live, out of testing mode and switched on for the category', () => {
    expect(emailPermission(base)).toEqual({ forward: true, reply: true, reason: null });
    for (const [patch, reason] of [
      [{ mode: 'off' }, 'email_off'], [{ mode: 'read_only' }, 'email_read_only'], [{ testing: true }, 'testing_mode'], [{ level: undefined }, 'category_off'],
    ] as const) expect(emailPermission({ ...base, ...patch })).toEqual({ forward: false, reply: false, reason });
    expect(emailPermission({ ...base, level: 'forward' })).toEqual({ forward: true, reply: false, reason: 'reply_off' });
    expect(emailPermission({ ...base, stop: 'reply_limit' })).toEqual({ forward: true, reply: false, reason: 'reply_limit' });
  });

  it('answers a thread as often as its category may, and never one a colleague is in', () => {
    const none = { same_category: 0, in_thread: 0, to_sender: 0, staff: false };
    const collect = { flow: 'collect', max_replies: 3, stop_after_staff: true } as const;
    expect(replyStop(none, collect)).toBeNull();
    expect(replyStop({ ...none, same_category: 2 }, collect)).toBeNull();
    expect(replyStop({ ...none, same_category: 3 }, collect)).toBe('reply_limit');
    expect(replyStop({ ...none, same_category: 1 }, { ...collect, flow: 'once' })).toBe('already_answered');
    expect(replyStop({ ...none, staff: true }, collect)).toBe('staff_in_thread');
    expect(replyStop({ ...none, staff: true }, { ...collect, stop_after_staff: false })).toBeNull();
    // Two machines answering each other, whatever the category.
    expect(replyStop({ ...none, in_thread: 5 }, { ...collect, max_replies: 5 })).toBe('reply_limit');
    expect(replyStop({ ...none, to_sender: 10 }, { ...collect, flow: 'once' })).toBe('reply_limit');
  });

  it('starts with the levels of the workflow it replaces, until somebody chooses', () => {
    expect(parseEmailSetting({ mode: 'off' })).toMatchObject({ mode: 'off', categories: DEFAULT_EMAIL_LEVELS });
    expect(parseEmailSetting({ mode: 'live', categories: {} }).categories).toEqual({});
  });

  it('reads anything unknown in the stored setting as off', () => {
    for (const value of [null, undefined, 'x', { mode: 'LIVE' }]) expect(parseEmailSetting(value).mode).toBe('off');
    expect(parseEmailSetting({ mode: 'live', categories: { SALES: 'reply', HR: 'yes' }, staff_domains: ['@Integra.test', 'no'] }))
      .toEqual({ mode: 'live', categories: { SALES: 'reply' }, staff_domains: ['integra.test'] });
    expect(normalizeDomain('integra')).toBeNull();
  });

  const plan = { auto_reply: { send: true, text: 'Terima kasih' }, forward: { send: false } };
  const route = { pic: { id: 'p1', name: 'Sari' } };
  it('forwards the enquiry at once when its question may not be asked', () => {
    const result = permittedPlan(plan, { mode: 'intake_ask', summary: 'Pintu' }, route, { forward: true, reply: false, reason: 'reply_off' }, new Date(0));
    expect(result.plan).toMatchObject({ auto_reply: { send: false }, forward: { send: true, pic_id: 'p1', summary: 'Pintu' } });
    expect(result.session.mode).toBe('handover');
    expect(result.held).toMatchObject({ reason: 'reply_off', reply: 'Terima kasih' });
  });
  it('records what it would have done when nothing may leave', () => {
    const result = permittedPlan({ ...plan, forward: { send: true } }, { mode: 'single_shot' }, route, { forward: false, reply: false, reason: 'email_read_only' }, new Date(0));
    expect(result).toMatchObject({ blocked: true, plan: { auto_reply: { send: false }, forward: { send: false } }, held: { reply: 'Terima kasih', forward_to: 'Sari' } });
  });
});

describe('writing an email', () => {
  it('frames the reply in its own language and never greets twice', () => {
    expect(emailReplyText('Pesan kami terima.', 'id', 'Budi Santoso')).toBe('Halo Budi,\n\nPesan kami terima.\n\nSalam,\nIntegra Group');
    expect(emailReplyText('Hello Budi, thank you.', 'en', 'Budi')).toBe('Hello Budi, thank you.\n\nBest regards,\nIntegra Group');
    expect(emailReplyText('已收到。', 'zh', null)).toBe('您好：\n\n已收到。\n\n此致\nIntegra Group');
    expect(emailReplyText('Ok.', 'en', 'http://spam.test buy')).toMatch(/^Hello,\n/);
  });
  it('greets a person by first name, signs for the team, and calls no company by a name', () => {
    expect(emailReplyText('We have it.', 'en', 'Clara Wells', 'Sales Support Team')).toBe('Hello Clara,\n\nWe have it.\n\nBest regards,\nSales Support Team\nIntegra Group');
    for (const name of ['PT Maju Jaya', 'Purchasing Maju', 'Sales Team', null, 'x@y.test', 'A B C D E']) expect(firstName(name)).toBeNull();
    expect(firstName('M. Rizky')).toBe('Rizky');
  });
  it('quotes the mail it answers, and lets nothing in it become markup', () => {
    const mail = { from: 'budi@maju.test', from_name: 'Budi', date: '2026-12-22T03:00:00Z', text: 'Halo <b>\nDua' };
    const quoted = withQuote('Baik.', mail, 'en');
    expect(quoted.text).toMatch(/^Baik\.\n\nOn 22 Dec 2026.*10:00.* Budi <budi@maju\.test> wrote:\n> Halo <b>\n> Dua$/);
    expect(quoted.html).toContain('gmail_quote');
    expect(quoted.html).toContain('&lt;b&gt;');
    expect(withQuote('Baik.', { ...mail, text: ' ' }).text).toBe('Baik.');
  });
  it('keeps the subject and escapes the text', () => {
    expect(replySubject('Re: RE: Harga')).toBe('Re: Harga');
    expect(textToHtml('<a> & "b"\nc')).toContain('&lt;a&gt; &amp; &quot;b&quot;<br>c');
  });
  it('still finds every WhatsApp phrase it replaces in the prompts', () => {
    const sources = ['prompt', 'classifier', 'intake'].flatMap((folder) => {
      const root = join(__dirname, '..', folder);
      return readdirSync(root).filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts')).map((name) => readFileSync(join(root, name), 'utf8'));
    }).join('\n');
    for (const [phrase] of EMAIL_PROMPT_PHRASES) expect(sources, phrase).toContain(phrase);
    expect(promptForEmail('You write ONE short WhatsApp acknowledgement for x')).toBe('You write ONE short email acknowledgement for x');
  });
});
