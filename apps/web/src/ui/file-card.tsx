import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { t } from '../i18n/t.ts';
import { cn } from '../lib';
import { fileKind, type FileKind } from './file-kind';

const COLOR: Record<FileKind, string> = {
  pdf: 'text-file-pdf', image: 'text-file-image', slides: 'text-file-slides', document: 'text-file-document', sheet: 'text-file-sheet',
  audio: 'text-file-audio', video: 'text-file-video', archive: 'text-file-archive', other: 'text-file-other',
};

const LABEL: Record<FileKind, string> = {
  pdf: 'PDF', image: t('Image'), slides: t('Presentation'), document: t('Document'), sheet: t('Spreadsheet'),
  audio: t('Audio'), video: t('Video'), archive: t('ZIP file'), other: t('File'),
};

const line = { stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' } as const;

/** What is drawn on the sheet, in a 28 × 34 box whose lower part (y 13 to 30) is free. */
const MARK: Record<FileKind, ReactNode> = {
  pdf: <text x="14" y="25.5" textAnchor="middle" fontSize="8.5" fontWeight="700" fill="currentColor">PDF</text>,
  image: <><circle cx="10" cy="16.5" r="1.8" fill="currentColor"/><path d="M6 27l5-5.5 3.5 3.5 3-3 4.5 5z" fill="currentColor"/></>,
  slides: <><circle cx="14" cy="21" r="5.5" {...line}/><path d="M14 15.500V21h5.5" {...line}/></>,
  document: <path d="M7.5 17h13M7.5 21.500h13M7.5 26h8" {...line}/>,
  sheet: <path d="M7 15.500h14v11.500H7zM7 21.25h14M14 15.500v11.5" {...line}/>,
  audio: <path d="M7.5 20v3M11 17v9M14.5 14.500v14M18 18v7M21 20.500v2" {...line}/>,
  video: <path d="M10.5 15.500v11l9-5.500z" fill="currentColor"/>,
  archive: <path d="M14 2.500v2M14 7v2M14 11.500v2M11.5 17.500h5v7h-5zM14 21v1" {...line}/>,
  other: <path d="M7.5 18h13M7.5 23h13" {...line}/>,
};

/**
 * A sheet of paper with a folded corner in the colour of its kind. Decorative: the name beside it says
 * what the file is. `size` is its height (default 34; 18 inside a chip).
 */
export function FileIcon({ kind, size = 34 }: { kind: FileKind; size?: number }) {
  return <svg aria-hidden="true" viewBox="0 0 28 34" height={size} width={(size * 28) / 34} className={cn('shrink-0', COLOR[kind])}>
    <path d="M5 0h14l9 9v20a5 5 0 0 1-5 5H5a5 5 0 0 1-5-5V5a5 5 0 0 1 5-5z" fill="currentColor"/>
    <g className="text-file-mark"><path d="M19 0l9 9h-6a3 3 0 0 1-3-3z" fill="currentColor" fillOpacity=".45"/>{MARK[kind]}</g>
  </svg>;
}

/**
 * One file of a message: its icon, name and format, the whole card opening it in a new tab.
 *
 * @param name The sender's file name; without one, the kind stands in ("Video").
 * @param mime Its MIME type, used when the name has no extension.
 * @param messageType WhatsApp's type of the message, the last resort for the kind.
 * @param href Where it opens. Without one the card is not a link and `note` says why.
 * @param note Shown after the format when there is no link.
 */
export function FileCard({ name, mime, messageType, href, note }: {
  name?: string | null; mime?: string | null; messageType?: string | null; href?: string | null; note?: string;
}) {
  const { kind, format } = fileKind(name, mime, messageType);
  const title = name?.trim() || LABEL[kind];
  const detail = [format ?? (name ? LABEL[kind] : null), href ? t('Open file') : note].filter(Boolean).join(' · ');
  const shape = 'flex w-[280px] min-w-0 max-w-full items-center gap-3 self-start rounded-md border border-hairline bg-card px-3 py-2.5 text-ink';
  const body = <>
    <FileIcon kind={kind}/>
    <span className="min-w-0 flex-1">
      <span className="block truncate text-body font-medium">{title}</span>
      <span className="block truncate text-small text-muted">{detail}</span>
    </span>
    {href && <ExternalLink size={14} aria-hidden="true" className="shrink-0 text-muted"/>}
  </>;
  return href
    ? <a href={href} target="_blank" rel="noopener noreferrer" title={title}
      className={cn(shape, 'no-underline transition-colors duration-fast ease-standard hover:border-hairline-strong hover:bg-hover hover:text-ink hover:no-underline focus-visible:shadow-focus focus-visible:outline-none')}>{body}</a>
    : <div className={shape} title={title}>{body}</div>;
}
