import type { Config } from 'tailwindcss';

/**
 * The design tokens as Tailwind theme values.
 *
 * Every colour is a CSS variable from src/index.css, so a class such as `bg-card` or `text-muted`
 * follows the light/dark theme (`[data-theme="dark"]` on <html>) without a `dark:` variant.
 * Opacity modifiers work too (`bg-status-amber/10`, `border-advance/30`): they are rendered with
 * `color-mix()` because a variable cannot be split into channels.
 */
type ColorFn = (options: { opacityValue?: string }) => string;
const token = (name: string): ColorFn => ({ opacityValue }) =>
  opacityValue === undefined || opacityValue === '1' || opacityValue.startsWith('var(')
    ? `var(${name})`
    : `color-mix(in oklch, var(${name}) calc(${opacityValue} * 100%), transparent)`;

const colors = {
  // surfaces
  page: token('--surface-page'),
  card: token('--surface-card'),
  subtle: token('--surface-subtle'),
  hover: token('--surface-hover'),
  sidebar: token('--surface-sidebar'),
  popover: token('--surface-popover'),
  // the filled button and a switch that is on
  primary: { DEFAULT: token('--primary'), hover: token('--primary-hover'), ink: token('--primary-ink') },
  tint: { DEFAULT: token('--surface-tint'), strong: token('--surface-tint-strong') },
  brown: { DEFAULT: token('--surface-brown'), strong: token('--surface-brown-strong') },
  'on-brown': token('--text-on-brown'),
  // text (and the ink surface used by tooltips, which is the same value in both themes)
  ink: token('--text-default'),
  muted: token('--text-muted'),
  'on-tint': token('--text-on-tint'),
  'on-ink': token('--text-on-ink'),
  // lines
  hairline: { DEFAULT: token('--border-default'), strong: token('--border-strong') },
  grid: token('--chart-grid'),
  // brand
  advance: { DEFAULT: token('--brand-advance'), hover: token('--brand-advance-hover'), ink: token('--on-color-advance') },
  commit: { DEFAULT: token('--brand-commit'), hover: token('--brand-commit-hover'), ink: token('--on-color-commit') },
  sales: token('--brand-sales'),
  // kinds of file, for FileIcon only
  file: {
    pdf: token('--file-pdf'), image: token('--file-image'), slides: token('--file-slides'), document: token('--file-document'), sheet: token('--file-sheet'),
    audio: token('--file-audio'), video: token('--file-video'), archive: token('--file-archive'), other: token('--file-other'), mark: token('--file-mark'),
  },
  // states
  // `amber-text` is the AA-safe amber for text (`text-status-amber-text`); plain amber stays for dots, icons, borders, fills.
  status: { amber: token('--status-amber'), 'amber-text': token('--status-amber-text'), emerald: token('--status-emerald'), red: token('--status-red') },
};

export default {
  darkMode: ['selector', '[data-theme="dark"]'],
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: colors as unknown as Record<string, string>,
      fontFamily: {
        sans: ['var(--font-body)'],
        display: ['var(--font-display)'],
        mono: ['var(--font-mono)'],
      },
      fontSize: {
        display: ['32px', { lineHeight: '1.2', letterSpacing: '-0.02em', fontWeight: '600' }],
        h1: ['24px', { lineHeight: '1.3', letterSpacing: '-0.01em', fontWeight: '600' }],
        h2: ['20px', { lineHeight: '1.3', letterSpacing: '-0.01em', fontWeight: '600' }],
        h3: ['var(--fs-h3)', { lineHeight: '1.4', fontWeight: '600' }],
        h4: ['var(--fs-h4)', { lineHeight: '1.4', fontWeight: '600' }],
        body: ['var(--fs-body)', { lineHeight: '1.5' }],
        small: ['var(--fs-small)', { lineHeight: '1.5' }],
        label: ['var(--fs-label)', { lineHeight: '1.4', fontWeight: '500' }],
        caption: ['var(--fs-caption)', { lineHeight: '1.5' }],
        stat: ['24px', { lineHeight: '1.2', letterSpacing: '-0.02em', fontWeight: '600' }],
      },
      borderRadius: {
        xs: 'var(--radius-xs)',
        sm: 'var(--radius-sm)',
        md: 'var(--radius-md)',
        lg: 'var(--radius-lg)',
        xl: 'var(--radius-xl)',
        pill: 'var(--radius-pill)',
        control: 'var(--radius-sm)',
        card: 'var(--radius-card)',
      },
      boxShadow: {
        menu: 'var(--shadow-menu)',
        floating: 'var(--shadow-floating)',
        focus: 'var(--focus-ring)',
        'focus-input': 'var(--focus-ring-input)',
      },
      spacing: {
        control: 'var(--control-height)',
        input: 'var(--input-height)',
        row: 'var(--row-height)',
        topbar: '56px',
        sidebar: '228px',
      },
      // Menus, dialogs and tooltips, from where Radix says they open.
      keyframes: { pop: { from: { opacity: '0', transform: 'scale(.97)' } }, fade: { from: { opacity: '0' } }, sheet: { from: { transform: 'translateY(100%)' } } },
      animation: { pop: 'pop 120ms var(--ease-standard)', fade: 'fade 120ms var(--ease-standard)', sheet: 'sheet 200ms var(--ease-standard)' },
      transitionDuration: { fast: 'var(--duration-fast)' },
      transitionTimingFunction: { standard: 'var(--ease-standard)' },
    },
  },
  plugins: [],
} satisfies Config;
