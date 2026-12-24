import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { IconButton } from './ui/button';
import { softStyle } from './ui/status';
import { t } from './i18n/t.ts';

type Tone = 'success' | 'error' | 'info';

export interface ToastInput {
  tone?: Tone;
  title: string;
  body?: ReactNode;
  /** One follow-up the person may want right away, such as undoing what just happened. */
  action?: { label: string; run(): void };
}

interface ToastEntry extends ToastInput { id: number; tone: Tone }

const ToastContext = createContext<((toast: ToastInput) => void) | null>(null);

/** Errors stay up longer: they are the ones somebody has to read and act on. */
const DURATION: Record<Tone, number> = { success: 4000, info: 5000, error: 8000 };

const TONE: Record<Tone, { icon: typeof Info; color: string }> = {
  success: { icon: CheckCircle2, color: 'var(--status-emerald)' },
  error: { icon: AlertCircle, color: 'var(--status-red)' },
  info: { icon: Info, color: 'var(--brand-commit)' },
};

/**
 * Short confirmations of what just happened, in the corner of the screen.
 *
 * Every change the dashboard saves should end in one of these. Without them a form that saved and
 * a form that silently failed look the same, which is exactly how the Settings page felt.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const next = useRef(1);

  const dismiss = useCallback((id: number) => setToasts((current) => current.filter((toast) => toast.id !== id)), []);
  const push = useCallback((input: ToastInput) => {
    const id = next.current++;
    // Four at most: a burst of saves should not bury the page under its own receipts.
    setToasts((current) => [...current.slice(-3), { ...input, tone: input.tone ?? 'success', id }]);
  }, []);

  return <ToastContext.Provider value={push}>
    {children}
    {/* At the top on a phone: the bottom holds the bar, the reply box and a sheet's buttons. */}
    {createPortal(
      <div className="pointer-events-none fixed bottom-4 right-4 max-lg:bottom-auto max-lg:top-[calc(env(safe-area-inset-top)+12px)] z-[60] flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2">
        {toasts.map((toast) => <ToastCard key={toast.id} toast={toast} onDismiss={() => dismiss(toast.id)}/>)}
      </div>,
      document.body,
    )}
  </ToastContext.Provider>;
}

/** A floating card: white, hairline, 8px radius, floating shadow, a state icon on the left. */
function ToastCard({ toast, onDismiss }: { toast: ToastEntry; onDismiss(): void }) {
  // The timer starts once per toast. Keyed on the callback, it would restart every time another
  // toast arrived, and a busy page would never clear its oldest receipt.
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  useEffect(() => {
    const timer = window.setTimeout(() => dismissRef.current(), DURATION[toast.tone]);
    return () => window.clearTimeout(timer);
  }, [toast.id, toast.tone]);

  const { icon: Icon, color } = TONE[toast.tone];
  return <div role={toast.tone === 'error' ? 'alert' : 'status'} aria-live={toast.tone === 'error' ? 'assertive' : 'polite'}
    className="pointer-events-auto flex items-start gap-2.5 rounded-md border p-3 shadow-floating" style={{ ...softStyle(color), color: 'var(--text-default)' }}>
    <Icon size={16} aria-hidden="true" className="mt-px shrink-0" style={{ color }}/>
    <div className="min-w-0 flex-1">
      <div className="text-body font-semibold">{toast.title}</div>
      {toast.body && <div className="mt-0.5 text-small">{toast.body}</div>}
      {toast.action && <button type="button" onClick={() => { toast.action!.run(); onDismiss(); }}
        className="mt-1.5 rounded-xs text-small font-medium text-ink underline underline-offset-2 focus-visible:shadow-focus focus-visible:outline-none">{toast.action.label}</button>}
    </div>
    <IconButton icon={X} label={t('Dismiss notification')} variant="ghost" size={24} className="-mr-1 -mt-1 max-lg:min-h-9 max-lg:min-w-9" onClick={onDismiss}/>
  </div>;
}

export function useToast() {
  const push = useContext(ToastContext);
  if (!push) throw new Error('useToast must be used inside <ToastProvider>');
  return push;
}
