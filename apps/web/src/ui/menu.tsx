import { DropdownMenu as Radix } from 'radix-ui';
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

/** shadcn's DropdownMenu (Radix) behind an icon button: arrow keys, Home, End, typing to find, Escape. */
export function DropdownMenu({ label, items, icon = EllipsisVertical, variant = 'ghost', size = 28, align = 'end', width = 220, className }: DropdownMenuProps) {
  // Not modal: an item often opens a dialog, which then takes the focus over by itself.
  return <Radix.Root modal={false}>
    <Radix.Trigger asChild><IconButton icon={icon} label={label} variant={variant} size={size} className={className}/></Radix.Trigger>
    <Radix.Portal>
      <Radix.Content align={align} sideOffset={4} collisionPadding={8} aria-label={label} style={{ width }} onClick={(event) => event.stopPropagation()}
        className="animate-pop z-50 rounded-md border border-hairline bg-popover p-1 text-ink shadow-menu">
        {items.map((item) => <Radix.Item key={item.label} disabled={item.disabled} title={item.hint} onSelect={() => item.onSelect()}
          className={cn('flex h-8 max-lg:h-11 cursor-default select-none items-center gap-2 rounded-xs px-2 text-body outline-none focus-visible:shadow-none data-[disabled]:pointer-events-none data-[highlighted]:bg-tint data-[disabled]:text-muted',
            item.destructive ? 'text-status-red' : 'text-ink')}>
          {item.icon && <item.icon size={15} aria-hidden="true" className={cn('shrink-0', item.destructive ? 'text-status-red' : 'text-muted')}/>}
          {item.label}
        </Radix.Item>)}
      </Radix.Content>
    </Radix.Portal>
  </Radix.Root>;
}
