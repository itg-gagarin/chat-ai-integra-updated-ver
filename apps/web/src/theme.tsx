import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { Moon, Sun } from 'lucide-react';
import { IconButton } from './ui/button';
import { t } from './i18n/t.ts';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'integra_theme';

/** Storage can be missing or throw (private windows, blocked site data); the theme then stays light. */
function readStoredTheme(): Theme {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function storeTheme(theme: Theme) {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Not persisted; the choice still applies for this visit.
  }
}

/** The design system swaps every token under `[data-theme="dark"]`, so one attribute is the whole switch. */
function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#181410' : '#ffffff');
}

// Applied once at import, before React renders, so a stored dark theme does not flash light first.
if (typeof document !== 'undefined') applyTheme(readStoredTheme());

interface ThemeContextValue {
  theme: Theme;
  setTheme(theme: Theme): void;
  toggleTheme(): void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

/** Owns `data-theme` on <html>. Light by default; the choice is kept in localStorage. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(readStoredTheme);

  useLayoutEffect(() => { applyTheme(theme); }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    storeTheme(next);
    setThemeState(next);
  }, []);
  const toggleTheme = useCallback(() => {
    setThemeState((current) => {
      const next = current === 'dark' ? 'light' : 'dark';
      storeTheme(next);
      return next;
    });
  }, []);

  const value = useMemo(() => ({ theme, setTheme, toggleTheme }), [theme, setTheme, toggleTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used inside <ThemeProvider>');
  return context;
}

/** A ghost icon button that flips between the light and dark theme. */
export function ThemeToggle({ size = 28, className }: { size?: number; className?: string }) {
  const { theme, toggleTheme } = useTheme();
  const dark = theme === 'dark';
  return <IconButton
    icon={dark ? Sun : Moon}
    label={dark ? t('Switch to light theme') : t('Switch to dark theme')}
    variant="ghost"
    size={size}
    className={className}
    onClick={toggleTheme}
  />;
}
