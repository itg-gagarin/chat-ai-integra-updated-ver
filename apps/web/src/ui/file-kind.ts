/** What a file is, told from its name first and its MIME type second. Free of React, so Node can test it. */
export type FileKind = 'pdf' | 'image' | 'slides' | 'document' | 'sheet' | 'audio' | 'video' | 'archive' | 'other';

const BY_EXTENSION: Record<string, FileKind> = {
  pdf: 'pdf',
  jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image', heic: 'image', svg: 'image', bmp: 'image', tif: 'image', tiff: 'image',
  ppt: 'slides', pptx: 'slides', key: 'slides', odp: 'slides',
  doc: 'document', docx: 'document', odt: 'document', rtf: 'document', txt: 'document',
  xls: 'sheet', xlsx: 'sheet', csv: 'sheet', ods: 'sheet',
  mp3: 'audio', ogg: 'audio', oga: 'audio', opus: 'audio', m4a: 'audio', wav: 'audio', aac: 'audio', amr: 'audio',
  mp4: 'video', mov: 'video', avi: 'video', mkv: 'video', webm: 'video', '3gp': 'video',
  zip: 'archive', rar: 'archive', '7z': 'archive', gz: 'archive', tar: 'archive',
};

const BY_MIME: ReadonlyArray<[RegExp, FileKind, string?]> = [
  [/pdf/, 'pdf', 'PDF'],
  [/presentation|powerpoint/, 'slides', 'PPT'],
  [/spreadsheet|excel|csv/, 'sheet', 'XLS'],
  [/wordprocessing|msword|opendocument\.text|rtf/, 'document', 'DOC'],
  [/zip|rar|7z|tar|compressed/, 'archive', 'ZIP'],
  [/^image\//, 'image'], [/^audio\//, 'audio'], [/^video\//, 'video'], [/^text\//, 'document', 'TXT'],
];

const BY_MESSAGE: Record<string, FileKind> = { image: 'image', sticker: 'image', audio: 'audio', video: 'video' };

/** The kind, and the format in a few capitals ("PDF", "XLSX") when it is known. */
export function fileKind(name?: string | null, mime?: string | null, messageType?: string | null): { kind: FileKind; format: string | null } {
  const extension = /\.([a-z0-9]{1,5})$/i.exec(name?.trim() ?? '')?.[1]?.toLowerCase();
  if (extension && BY_EXTENSION[extension]) return { kind: BY_EXTENSION[extension], format: extension.toUpperCase() };
  const type = mime?.split(';')[0]?.trim().toLowerCase() ?? '';
  const match = BY_MIME.find(([pattern]) => pattern.test(type));
  if (match) {
    const subtype = type.split('/')[1] ?? '';
    return { kind: match[1], format: match[2] ?? (/^[a-z0-9]{2,5}$/.test(subtype) ? subtype.toUpperCase() : null) };
  }
  return { kind: BY_MESSAGE[messageType ?? ''] ?? 'other', format: extension?.toUpperCase() ?? null };
}
