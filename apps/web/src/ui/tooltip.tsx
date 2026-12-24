import type { ReactElement, ReactNode } from 'react';
import { Tooltip as Radix } from 'radix-ui';

/** Once, around the app: moving from one icon to the next shows the next name without a wait. */
export const TooltipProvider = ({ children }: { children: ReactNode }) => <Radix.Provider delayDuration={350}>{children}</Radix.Provider>;

/** An ink tooltip on hover and keyboard focus, around one focusable element. `IconButton` has its own. */
export function Tooltip({ content, placement = 'top', children }: { content: ReactNode; placement?: 'top' | 'bottom' | 'right'; children: ReactElement }) {
  return <Radix.Root>
    <Radix.Trigger asChild>{children}</Radix.Trigger>
    <Radix.Portal>
      <Radix.Content side={placement} sideOffset={6} collisionPadding={8}
        className="animate-fade pointer-events-none z-[70] max-w-[280px] whitespace-pre-line rounded-sm bg-ink px-2 py-1 text-[12px] font-medium leading-[1.5] text-on-ink">
        {content}
      </Radix.Content>
    </Radix.Portal>
  </Radix.Root>;
}
