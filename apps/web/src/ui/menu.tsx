import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { EllipsisVertical, type LucideIcon } from 'lucide-react';
import { cn } from '../lib';
import { IconButton } from './button';

export interface MenuItem {
  /** Sentence case, the action on the object: "Edit labels", "Delete permanently". */
  label: string;
  /** Lucide icon, 15px muted (red for destructive items). */
  icon?: LucideIcon;
  onSelect(): void;
  disabled?: boolean;
  /** Red text and icon. Put destructive items last. */
  destructive?: boolean;
  /** Native tooltip with a short explanation. */
  hint?: string;
}

export interface DropdownMenuProps {
  /** Accessible name of the trigger and the menu, e.g. "Actions for Door catalog 2026". */
  label: string;
  items: ReadonlyArray<MenuItem>;
  /** Trigger glyph. Default `EllipsisVertical` (the "More" button at the end of a row). */
  icon?: LucideIcon;
  /** Trigger style and size, as for `IconButton`. Default ghost, 28px. */
  variant?: 'outline' | 'ghost';
  size?: number;
  /** Which trigger edge the menu lines up with. Default `end` (right edges aligned). */
  align?: 'start' | 'end';
  /** Menu width in px. Default 220. */
  width?: number;
  className?: string;
}

const GAP = 4;
const EDGE = 8;

/**
 * An icon button that opens a small action menu. The menu is rendered into <body> with fixed
 * coordinates, so a card or a sideways-scrolling table cannot clip it; it flips above the trigger
 * when there is no room below.
 *
 * Keyboard: Enter, Space or ArrowDown on the trigger opens it with the first item focused; ArrowUp
 * opens it on the last. Inside, ArrowUp/ArrowDown move (wrapping), Home/End jump, Enter or Space
 * runs the item, Escape closes and returns focus to the trigger, Tab closes. A click outside, a
 * scroll or a resize closes it too, since a fixed menu would otherwise drift away from its trigger.
 */
export function DropdownMenu({ label, items, icon = EllipsisVertical, variant = 'ghost', size = 28, align = 'end', width = 220, className }: DropdownMenuProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [position, setPosition] = useState<{ top: number; left: number; focus: 'first' | 'last' } | null>(null);
  const open = position !== null;

  const close = (refocus: boolean) => { setPosition(null); if (refocus) trigger.current?.focus(); };
  const show = (focus: 'first' | 'last') => {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    const left = align === 'end' ? rect.right - width : rect.left;
    setPosition({ top: rect.bottom + GAP, left: Math.min(Math.max(EDGE, left), window.innerWidth - width - EDGE), focus });
  };

  const enabledItems = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? [])];

  // Flip above the trigger when the menu would run off the bottom of the window, then focus an item.
  useLayoutEffect(() => {
    if (!position || !menu.current || !trigger.current) return;
    const height = menu.current.offsetHeight;
    const rect = trigger.current.getBoundingClientRect();
    if (rect.bottom + GAP + height > window.innerHeight - EDGE && rect.top - GAP - height > EDGE) {
      menu.current.style.top = `${rect.top - GAP - height}px`;
    }
    const options = enabledItems();
    (position.focus === 'last' ? options[options.length - 1] : options[0])?.focus();
    // Runs once per opening; later position changes are not wanted here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) close(false);
    };
    const onMove = () => close(false);
    window.addEventListener('mousedown', onPointer);
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      window.removeEventListener('mousedown', onPointer);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [open]);

  const onTriggerKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      show(event.key === 'ArrowUp' ? 'last' : 'first');
    }
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); close(true); return; }
    if (event.key === 'Tab') { close(false); return; }
    const options = enabledItems();
    if (!options.length) return;
    const index = options.indexOf(document.activeElement as HTMLButtonElement);
    let next: number | null = null;
    if (event.key === 'ArrowDown') next = (index + 1) % options.length;
    else if (event.key === 'ArrowUp') next = (index - 1 + options.length) % options.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = options.length - 1;
    if (next === null) return;
    event.preventDefault();
    options[next]?.focus();
  };

  return <>
    <IconButton ref={trigger} icon={icon} label={label} variant={variant} size={size} className={className}
      aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      onClick={() => (open ? close(false) : show('first'))} onKeyDown={onTriggerKeyDown}/>
    {position && createPortal(
      <div ref={menu} id={menuId} role="menu" aria-label={label} onKeyDown={onMenuKeyDown}
        className="fixed z-50 flex flex-col rounded-md border border-hairline bg-card p-1 text-ink shadow-menu"
        style={{ top: position.top, left: position.left, width }}>
        {items.map((item) => <button key={item.label} type="button" role="menuitem" tabIndex={-1} disabled={item.disabled} title={item.hint}
          onClick={() => { close(true); item.onSelect(); }}
          className={cn(
            'flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-body transition-colors duration-fast',
            'hover:bg-subtle focus-visible:bg-subtle focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50',
            item.destructive ? 'text-status-red' : 'text-ink',
          )}>
          {item.icon && <item.icon size={15} aria-hidden="true" className={cn('shrink-0', item.destructive ? 'text-status-red' : 'text-muted')}/>}
          {item.label}
        </button>)}
      </div>,
      document.body,
    )}
  </>;
}
