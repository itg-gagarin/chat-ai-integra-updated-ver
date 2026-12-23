import type { CategoryClassification, MessageCategory, MessageFlag } from '@integra/shared';
import { activeCategoryCodes } from '../rules/category-list';

/**
 * Reports of misconduct by an Integra employee (2026-12-11, docs/MISCONDUCT-REPORT-PLAN.md).
 *
 * Someone, an employee or an outsider, reports what an employee did: fraud, theft, an illegal fee,
 * abuse of authority, harassment, intimidation, or other mistreatment. Three things follow, and all
 * of them are code rather than policy, so no edit in the dashboard can switch them off:
 *
 *  - the kind of report decides who has it, whatever category the model chose (2026-12-23, the
 *    user's table, REPORT_TYPE): employment, safety and conduct are HR's, fraud and leaked data
 *    are Internal Audit's. A report whose kind is not clear is Internal Audit's. A report to Internal
 *    Audit reaches nobody else: with no PIC there it is an alert, not a forward to HR or the General
 *    PIC. The conversation keeps its desk for its follow-ups;
 *  - INTERNAL_AUDIT is a category made in the dashboard, so it may not exist yet, or be archived.
 *    Until the live policy has it, every report is HR's: HR_MISCONDUCT, then the ordinary
 *    HR desk, then the usual fallback chain. `misconductDeskFor` is the one place that decides;
 *  - the reply is written by the model, following the user's approved wording with at most one
 *    short line of concern, asking the sender for nothing, with no PIC contact,
 *    and is checked by `misconductReplyProblems` before it is sent. Whatever fails falls back to
 *    the approved text in response-policy.yaml (`misconduct_report`).
 *
 * One exception (2026-12-23, the user's three questions): on WhatsApp, a report for Internal Audit is
 * first asked who, which department and where, in approved words the model does not write, when that
 * category's checklist is on (orchestrator runIntake). It is forwarded with the answers, at once to
 * whoever cannot say or asks for a person, and after an hour of silence. By email nothing is asked.
 *
 * It beats `employee_inquiry`: a message carrying both is a report, not a question about a person.
 *
 * Every value here is a literal rather than read from @integra/shared at runtime: a constant added
 * to that package stays undefined in the dev container until its image is rebuilt.
 */
export const MISCONDUCT_FLAG = 'misconduct_report' satisfies MessageFlag;

/** Where a report is filed and routed, whoever sent it and whoever is reported. */
export interface MisconductDesk { category: MessageCategory; routing_key: string }

/** The category reports belong to once the live policy has it. */
export const AUDIT_CATEGORY = 'INTERNAL_AUDIT';

/**
 * Internal Audit's reports. A key of its own because an ordinary question to Internal Audit is not
 * a report: the marked subject, the missing copies and the conversation that never splits all follow
 * the desk of record. Internal Audit's own PICs receive it; nobody has to be added to this desk.
 */
export const AUDIT_MISCONDUCT_DESK: MisconductDesk = { category: AUDIT_CATEGORY, routing_key: 'INTERNAL_AUDIT_MISCONDUCT' };

/** HR's reports: a desk under HR, and the ordinary HR desk takes them while it has nobody of its own. */
export const HR_MISCONDUCT_DESK: MisconductDesk = { category: 'HR', routing_key: 'HR_MISCONDUCT' };

export type ReportType = NonNullable<CategoryClassification['report_type']>;

/** The user's table of 2026-12-23: who has each kind, what the PIC reads, and what the model is told. */
export const REPORT_TYPE: Record<ReportType, { category: 'HR' | typeof AUDIT_CATEGORY; label: string; hint: string }> = {
  employment: {
    category: 'HR', label: 'Ketenagakerjaan',
    hint: 'an employment dispute, unpaid wages or overtime, dismissal, discrimination, workers\' rights denied, underage workers, restricting workers\' freedom, working under threat',
  },
  safety: { category: 'HR', label: 'Keselamatan dan kesehatan kerja (K3)', hint: 'unsafe working conditions, missing or inadequate protective equipment (APD)' },
  conduct: { category: 'HR', label: 'Etika dan perilaku', hint: 'harassment, intimidation or bullying, verbal, non-verbal or visual, and other offensive behaviour by an employee' },
  fraud: {
    category: AUDIT_CATEGORY, label: 'Fraud, korupsi, kickback',
    hint: 'manipulated data or prices, theft, embezzlement, a bribe, fee or gratification, money asked into a personal account, mark-up, abuse of authority that causes a loss',
  },
  data_leak: { category: AUDIT_CATEGORY, label: 'Kerahasiaan data', hint: 'confidential data or information spread or leaked' },
};

/**
 * The category a report of this kind is filed under: Internal Audit when the kind is not clear, and
 * for every kind when the person reported works in HR (the user, 2026-12-23), who would read it.
 */
export const reportCategory = (type?: ReportType | null, aboutHr = false): string => (type && !aboutHr ? REPORT_TYPE[type].category : AUDIT_CATEGORY);

/** Whether the policy given has Internal Audit as an active category. Until then every report is HR's. */
export const auditTakesReports = (categoryPolicy: Parameters<typeof activeCategoryCodes>[0]): boolean =>
  activeCategoryCodes(categoryPolicy).includes(AUDIT_CATEGORY);

/**
 * The desk for a report filed under `category`: HR's own when it is HR, Internal Audit's for every
 * other one, so a report can never be delivered to, say, Sales. The classifier files the report by
 * its kind (reportCategory) and everything after it, a resend included, reads the category on record.
 */
export function misconductDeskFor(categoryPolicy: Parameters<typeof activeCategoryCodes>[0], category?: string | null): MisconductDesk {
  return category === 'HR' || !auditTakesReports(categoryPolicy) ? HR_MISCONDUCT_DESK : AUDIT_MISCONDUCT_DESK;
}

/** Put in front of the forward email's subject, so the PIC sees what it is before opening it. */
export const MISCONDUCT_SUBJECT_MARKER = '[Laporan pelanggaran – rahasia]';

/** Nobody active staffs the desk: the ordinary HR desk takes an HR_MISCONDUCT report, nobody an Internal Audit one. */
export type DeskFallbackReason = 'no_active_pic_in_misconduct_desk';

export function reportsMisconduct(flags?: readonly string[] | null): boolean {
  return (flags ?? []).includes(MISCONDUCT_FLAG);
}

/** The category a message is filed and routed under: the desk's for a report, the model's own otherwise. */
export function categoryForFlags(category: MessageCategory, flags: readonly string[] | null | undefined, desk: MisconductDesk): MessageCategory {
  return reportsMisconduct(flags) ? desk.category : category;
}

/** Whether a desk (a routing key, as stored on a matter or a forward) holds reports, HR's old ones included. */
export function isMisconductDesk(routingKey?: string | null): boolean {
  return routingKey === AUDIT_MISCONDUCT_DESK.routing_key || routingKey === HR_MISCONDUCT_DESK.routing_key;
}

// --- checking a generated reply ----------------------------------------------------------------

const PHONE_NUMBER = /\+?\d[\d\s-]{6,}\d/;
const EMAIL_ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const LINK = /\bhttps?:\/\/|\bwww\.|\b[\w-]+\.(?:com|co\.id|id|net|org|biz|info)\b/i;

/**
 * The relevant team contacting the sender for further information (2026-12-11, the user's
 * wording). That is the team reaching out, not a request to the sender, so it is taken out before
 * the request check reads the text. Only the team, never a person, and never the sender's contact.
 */
const TEAM_WILL_CONTACT = [
  /\b(?:tim\s+(?:terkait|kami)|kami)\s+akan\s+menghubungi\s+anda(?:\s+(?:untuk|guna)\s+(?:informasi|keterangan)\s+lebih\s+lanjut)?/gi,
  /\b(?:the\s+relevant\s+team|our\s+team|the\s+team|we)\s+will\s+(?:contact|reach\s+out\s+to|get\s+in\s+touch\s+with)\s+you(?:\s+for\s+(?:further|more)\s+information)?/gi,
  /相关团队(?:会|将)(?:与您联系|联系您)(?:[，,]?\s*以?(?:了解|获取)?(?:更多|进一步)的?(?:信息|情况))?/g,
];

/**
 * Empathy laid on too thick (2026-12-11, the user's decision): one short line of concern is
 * welcome; stacked phrases, deep regret, praise for courage and exclamation marks are not.
 */
const OVERDONE = [
  /[!！]/,
  /\bsangat\s+menyesal\b|\b(?:sudah|telah)\s+berani\b|\bkeberanian\s+anda\b|\bkeselamatan\s+(?:dan|serta)\s+kenyamanan\b|\bsangat\s+penting\s+bagi\s+kami\b/i,
  /\b(?:deeply|truly|so|extremely|terribly)\s+sorry\b|\bbrave(?:ly)?\b|\bcourage(?:ous)?\b|\bsafety\s+and\s+(?:well-?being|comfort)\b|\bextremely\s+important\s+to\s+us\b/i,
  /非常抱歉|深感遗憾|勇敢|勇气|安全和(?:舒适|身心健康)|非常重要/,
];

/** Short: the approved text is two sentences, one line of concern makes three. */
const MAX_SENTENCES = 4;
const MAX_WORDS = 60;

function tooLong(text: string, language: 'id' | 'en' | 'zh'): boolean {
  const sentences = text.split(/[.!?。！？]+/).filter((part) => part.trim().length > 0).length;
  if (sentences > MAX_SENTENCES) return true;
  return language !== 'zh' && (text.match(/\p{L}[\p{L}'-]*/gu) ?? []).length > MAX_WORDS;
}

/** A punishment or an outcome for the person reported. Nobody knows yet what will happen. */
const PROMISES_OUTCOME = [
  /\b(?:sanksi|dipecat|pemecatan|dihukum|hukuman|diberhentikan|pemberhentian|phk|dikeluarkan|ditindak\s+tegas|tindakan\s+tegas|tindakan\s+disiplin|dipidanakan|diproses\s+hukum)\b/i,
  /\b(?:sanction(?:s|ed)?|punish(?:ed|ment)?|fired|dismiss(?:ed|al)?|terminat(?:e|ed|ion)|disciplinary|prosecut\w*|held\s+accountable|face\s+consequences)\b/i,
  /处罚|惩罚|开除|解雇|辞退|追究/,
];

/** A time or a date for anything. "Soon" without a time is allowed; a time is a promise. */
const PROMISES_TIME = [
  /\b\d+\s*(?:x\s*)?(?:menit|jam|hari|minggu|bulan)\b/i,
  /\b(?:besok|lusa|minggu\s+depan|bulan\s+depan|dalam\s+waktu|paling\s+lambat|selambat-lambatnya|sesegera\s+mungkin|secepatnya|senin|selasa|rabu|kamis|jum'?at|sabtu)\b/i,
  /\b\d+\s*(?:minutes?|hours?|days?|weeks?|months?)\b/i,
  /\b(?:tomorrow|next\s+(?:week|month)|within\s+(?:\d+|an?|one|two|three|the\s+next)|no\s+later\s+than|as\s+soon\s+as\s+possible|asap|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i,
  /\d+\s*(?:分钟|小时|天|周|个月)|明天|下周|尽快|马上|立即|之内|以内/,
];

/** A verdict on the accusation, either way. The reply may care for the sender; it may not judge. */
const JUDGES_ACCUSATION = [
  /\b(?:terbukti|fitnah|tuduhan\s+palsu|tidak\s+benar|memang\s+benar|tidak\s+(?:dapat|bisa)\s+dibenarkan|keterlaluan)\b/i,
  /\b(?:proven|unproven|unfounded|baseless|false\s+accusation|is\s+(?:not\s+)?true|untrue|unacceptable|inexcusable)\b/i,
  /属实|诬告|诽谤|不可接受/,
];

/** Telling the sender to take it up with the person reported, or with their superior. */
const SENDS_TO_REPORTED_PERSON = [
  /\b(?:hubungi|menghubungi|temui|menemui|tegur|menegur|konfrontasi|bicarakan|membicarakan|selesaikan|menyelesaikan)\b[^.!?]{0,30}\b(?:yang\s+bersangkutan|ybs|beliau|orang\s+tersebut|orangnya|pelaku|atasan|supervisor|manajer|manager|dia)\b/i,
  /\b(?:contact|speak\s+(?:to|with)|talk\s+(?:to|with)|confront|approach|raise\s+it\s+with|reach\s+out\s+to)\b[^.!?]{0,30}\b(?:the\s+person|him|her|them|your\s+(?:supervisor|manager|boss)|the\s+employee|the\s+staff\s+member)\b/i,
  /(?:联系|找|和|与)(?:他|她|对方|当事人|该员工)/,
];

/**
 * A request or an invitation for more information (2026-12-11, the user's decision): the reply
 * asks the sender for nothing. Matched on the asking words, not on the topic: "the report you
 * sent" and "terima kasih sudah menceritakan" are thanks and pass; "kirimkan buktinya" and "let us
 * know" ask and do not. "The relevant team will contact you for further information" is taken out
 * first (TEAM_WILL_CONTACT): it is the team reaching out, not a request.
 */
const INVITES_MORE_INFORMATION = [
  /[?？]/,
  // A question without its question mark: a sentence that opens with a question word.
  /(?:^|[.!。！]\s*)(?:apakah|kapan|siapa|di\s?mana|bagaimana|bisakah|bolehkah|maukah|could\s+you|can\s+you|would\s+you|do\s+you|did\s+you|when\s+did|where\s+did|who\s+(?:is|was|did))\b/i,
  /吗(?:[。！]|$)/,
  /\b(?:menambahkan|tambahkan|kirimkan|ceritakan|jelaskan|lampirkan|silakan|silahkan|berkenan)\b/i,
  /\b(?:informasi|keterangan|detail|data|cerita|foto)\s+(?:tambahan|lebih\s+lanjut|lengkap(?:nya)?|lainnya)\b/i,
  /\bbukti(?:nya)?\b/i,
  /\b(?:melalui|lewat|di)\s+(?:chat|percakapan|pesan)\s+ini\b/i,
  /\b(?:share|provide|send|add|give|attach|tell\s+us)\b[^.!?]{0,40}?\b(?:more|further|additional|details?|information|evidence|proof|photos?|pictures?)\b/i,
  /\b(?:more|further|additional|any)\s+(?:details?|information|evidence|proof)\b/i,
  /\bevidence\b|\blet\s+us\s+know\b|\bif\s+you\s+wish\b|\bfeel\s+free\b|\bin\s+this\s+chat\b|\breply(?:ing)?\s+(?:here|to\s+this)\b/i,
  /补充|提供更多|更多(?:的)?(?:信息|细节|详情|资料)|证据|告诉我们|如您愿意|如果您愿意|请(?:发送|提供|告知)/,
  // Sending the sender to make the contact themselves: the team contacts them, not the other way.
  /\banda\s+(?:dapat|bisa|boleh)\s+menghubungi\b|\byou\s+(?:can|may|could)\s+(?:contact|reach|call|message)\b|您可以(?:联系|致电)/i,
];

/**
 * A department named. The report goes to "the relevant team": if the person reported works there,
 * "your report has gone to HR" is the last thing the sender should read.
 */
const NAMES_A_DEPARTMENT = [
  /\b(?:hrd?|hrga|sdm|personalia|human\s+resources?)\b/i,
  /\b(?:internal\s+audit(?:ors?)?|(?:audit(?:or)?|tim\s+audit)\s+internal|tim\s+audit|audit\s+(?:team|department))\b/i,
  /人力资源|人事部|内部审计|审计部/,
];

/** Words that look like names in a message but never are one. Compared lower-cased. */
const NOT_A_NAME = new Set([
  'integra', 'group', 'indonesia', 'whatsapp', 'saya', 'kami', 'anda', 'kamu', 'aku', 'dia', 'mereka', 'beliau',
  'bapak', 'ibu', 'pak', 'bu', 'mas', 'mbak', 'kak', 'hrd', 'pic', 'the', 'and', 'this', 'that', 'yang', 'dan',
  // What follows "kak" or "pak" in a chat is as often a verb as a name: "kak mau tanya".
  'mau', 'mohon', 'ingin', 'boleh', 'tolong', 'minta', 'ada', 'apa', 'bisa', 'sudah', 'belum', 'tidak', 'ini', 'itu',
  'untuk', 'dengan', 'karena', 'juga', 'kalau', 'kita', 'selamat', 'pagi', 'siang', 'sore', 'malam', 'halo', 'hello',
  'januari', 'februari', 'maret', 'april', 'mei', 'juni', 'juli', 'agustus', 'september', 'oktober', 'november', 'desember',
  'january', 'february', 'march', 'may', 'june', 'july', 'august', 'october', 'december',
  'senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu', 'minggu',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
]);

/** A word after a form of address is a name, in any case: "pak budi" names Budi as surely as "Pak Budi". */
const AFTER_ADDRESS = /(?:^|[^\p{L}])(?:pak|bapak|bu|ibu|mas|mbak|mba|bang|abang|kak|kakak|sdr|saudara|saudari|koh|cik|om|tante|mr|mrs|ms|miss|mister)\.?\s+(\p{L}[\p{L}'-]{1,})/giu;
/** A Chinese name with a form of address or a title after it: 王经理, 李先生. */
const HAN_NAME = /\p{Script=Han}{1,3}(?:先生|女士|小姐|经理|主管|组长|科长|部长|师傅|总监)/gu;
const WORD = /\p{L}[\p{L}'-]*/gu;

/**
 * Who the sender may have named: words after a form of address, capitalised or upper-case words in
 * the middle of a sentence, and Chinese names with a title. A message typed in Title Case ("Saya
 * Mau Lapor") reads every word as a name, so there only the forms of address count. Words the
 * approved reply itself uses are never names.
 */
export function namesInMessage(message: string, approved = ''): string[] {
  const found = new Set<string>();
  const approvedWords = new Set((approved.toLowerCase().match(WORD) ?? []));
  const keep = (word: string) => {
    const lower = word.toLowerCase();
    if (lower.length >= 3 && !NOT_A_NAME.has(lower) && !approvedWords.has(lower)) found.add(lower);
  };

  for (const match of message.matchAll(AFTER_ADDRESS)) keep(match[1]!);
  for (const match of message.matchAll(HAN_NAME)) found.add(match[0]);

  const words = message.match(WORD) ?? [];
  const long = words.filter((word) => word.length >= 3);
  const titleCase = long.length > 0 && long.filter((word) => /^\p{Lu}/u.test(word)).length / long.length >= 0.6;
  if (!titleCase) {
    for (const sentence of message.split(/[.!?\n]+/)) {
      const inSentence = sentence.match(WORD) ?? [];
      // The first word of a sentence is capitalised whatever it is.
      for (const word of inSentence.slice(1)) {
        if (/^\p{Lu}\p{Ll}{2,}$/u.test(word) || /^\p{Lu}{3,}$/u.test(word)) keep(word);
      }
    }
  }
  return [...found];
}

function mentions(text: string, name: string): boolean {
  if (/\p{Script=Han}/u.test(name)) return text.includes(name);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^\\p{L}])${escaped}(?:[^\\p{L}]|$)`, 'iu').test(text);
}

/**
 * What is wrong with a generated reply to a misconduct report, in the codes the validation result
 * records. Any one of them sends the approved text instead.
 *
 * These are a net under the prompt, not a proof: they catch a name the sender wrote, a phone
 * number, a time, a sanction, a verdict, a department, a question or a request for more
 * information, overdone empathy, and a reply too long. "Confidential" is allowed but no longer
 * required (2026-12-11): the user's wording does not use it. They cannot catch a paraphrase ("the
 * person you mentioned in the warehouse"), a job title, or a judgement, a request or a gush worded
 * in a way the lists do not know.
 */
export function misconductReplyProblems(text: string, context: ReplyCheckContext): string[] {
  const problems = commonProblems(text, context);
  const asked = TEAM_WILL_CONTACT.reduce((rest, pattern) => rest.replace(pattern, ' '), text);
  if (INVITES_MORE_INFORMATION.some((pattern) => pattern.test(asked))) problems.push('asks_for_more_information');
  return problems;
}

/** What each of Internal Audit's shipped questions has to say to have been asked at all. */
const ASKS_FOR: Record<string, RegExp> = {
  reported_person: /\b(?:siapa|nama(?:nya)?|who|whom|name)\b|谁|哪位|姓名/i,
  reported_department: /\b(?:departemen|bagian|divisi|department|division)\b|部门/i,
  incident_location: /\b(?:di\s?mana|lokasi(?:nya)?|tempat(?:nya)?|where|location|place)\b|哪里|哪儿|何处|地点/i,
};

/** Asked of a reporter by nobody: who they are, how to reach them, or proof. */
const ASKS_TOO_MUCH = [
  /\b(?:nama|identitas|nomor|alamat|jabatan)\s+(?:lengkap\s+)?(?:anda|kamu|kakak|bapak|ibu)\b|\b(?:anda|kamu)\s+siapa\b|\bbukti(?:nya)?\b/i,
  /\byour\s+(?:full\s+)?(?:name|identity|(?:phone\s+)?number|address|position)\b|\bwho\s+are\s+you\b|\b(?:evidence|proof)\b/i,
  /(?:您|你)的?(?:姓名|名字|身份|电话|职位)|证据/,
];

/** Nobody has decided what stays secret, so the reply may not promise it. */
const PROMISES_SECRECY = [
  /(?<!\b(?:data|informasi|dokumen|perusahaan)\s)\brahasia\b|\b(?:dirahasiakan|merahasiakan|kerahasiaan|anonim|dijamin|menjamin|pasti\s+aman)\b/i,
  /\b(?:confidential(?!\s+(?:data|information|documents?))|confidentiality|confidentially|anonym(?:ous|ity|ously)|guarantee[ds]?)\b/i,
  /保密|匿名|保证/,
];

/**
 * The same net for a turn of Internal Audit's questions (2026-12-23). One that asks must ask the
 * question due, because it is recorded as asked (all of them `together` by email); one that answers the reporter must ask nothing.
 */
export function reportQuestionProblems(text: string, context: ReplyCheckContext, asked: readonly string[], together = false): string[] {
  const problems = commonProblems(text, context);
  if (ASKS_TOO_MUCH.some((pattern) => pattern.test(text))) problems.push('asks_for_more_information');
  if (PROMISES_SECRECY.some((pattern) => pattern.test(text))) problems.push('promises_secrecy');
  if (!asked.length && /[?？]/.test(text)) problems.push('unexpected_question');
  if (asked.length && !/[?？]/.test(text)) problems.push('missing_question');
  if (!together && (text.match(/[?？]/g) ?? []).length > 1) problems.push('several_questions');
  if (asked.some((key) => ASKS_FOR[key] && !ASKS_FOR[key]!.test(text))) problems.push('question_left_out');
  return problems;
}

interface ReplyCheckContext {
  language: 'id' | 'en' | 'zh'; senderMessage: string; picNames: readonly string[]; approved?: string | null;
  /** The answer to "who is being reported", where a bare "budi" is a name without looking like one. */
  reported?: string | null;
}

/** Words of that answer which are no name. */
const NO_NAME_IN_ANSWER = new Set(['orang', 'staf', 'staff', 'karyawan', 'bagian', 'departemen', 'divisi', 'dari', 'person', 'employee', 'someone', 'from', 'department', 'tahu', 'bersedia', 'menjawab', 'know', 'unknown']);

function commonProblems(text: string, context: ReplyCheckContext): string[] {
  const problems: string[] = [];
  const answered = (context.reported?.match(WORD) ?? []).map((word) => word.toLowerCase())
    .filter((word) => (word.length >= 3 || /\p{Script=Han}/u.test(word)) && !NOT_A_NAME.has(word) && !NO_NAME_IN_ANSWER.has(word));
  if (PHONE_NUMBER.test(text)) problems.push('contains_phone_number');
  if (EMAIL_ADDRESS.test(text)) problems.push('contains_email');
  if (LINK.test(text)) problems.push('contains_url');
  if (context.picNames.some((name) => name.trim() && mentions(text, name.trim()))) problems.push('names_a_pic');
  if ([...namesInMessage(context.senderMessage, context.approved ?? ''), ...answered].some((name) => mentions(text, name))) problems.push('names_reported_person');
  if (NAMES_A_DEPARTMENT.some((pattern) => pattern.test(text))) problems.push('names_a_department');
  if (PROMISES_OUTCOME.some((pattern) => pattern.test(text))) problems.push('promises_outcome');
  if (PROMISES_TIME.some((pattern) => pattern.test(text))) problems.push('promises_time');
  if (JUDGES_ACCUSATION.some((pattern) => pattern.test(text))) problems.push('judges_accusation');
  if (SENDS_TO_REPORTED_PERSON.some((pattern) => pattern.test(text))) problems.push('sends_sender_to_reported_person');
  if (OVERDONE.some((pattern) => pattern.test(text))) problems.push('overdone_empathy');
  if (tooLong(text, context.language)) problems.push('too_long');
  return problems;
}
