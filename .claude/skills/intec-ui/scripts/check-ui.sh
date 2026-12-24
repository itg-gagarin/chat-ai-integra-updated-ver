#!/usr/bin/env bash
# Read-only UI check for apps/web/src. Greps for patterns the redesign banned and prints
# every hit with file:line. Exit 0 = clean, 1 = findings, 2 = setup problem. Changes nothing.
#
#   bash .claude/skills/intec-ui/scripts/check-ui.sh            # whole of apps/web/src
#   bash .claude/skills/intec-ui/scripts/check-ui.sh <dir|file>  # narrower target
#
# Intentional exceptions are built into the checks below (and listed in SKILL.md):
#   - raw hex: src/index.css (the token definitions) and src/theme.tsx (the <meta theme-color>);
#   - <h1>: src/shell.tsx (the top-bar title) and src/pages/login.tsx (outside the shell);
#   - font-bold: the "ITG-Assistant" wordmark lines;

set -u

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(git -C "$here" rev-parse --show-toplevel 2>/dev/null || (cd "$here/../../../.." && pwd))"
target="${1:-$root/apps/web/src}"
if [ ! -e "$target" ]; then echo "check-ui: $target not found" >&2; exit 2; fi

found=0
inc=(--include=*.ts --include=*.tsx)

# report <title> <why> <hits>
report() {
  if [ -n "$3" ]; then
    found=1
    printf '\n[FAIL] %s\n       %s\n' "$1" "$2"
    printf '%s\n' "$3" | sed "s|^$root/||; s|^|       |"
  fi
}

hits=$(grep -rnE "(text-white|text-slate-[0-9]|border-white/|bg-white/|text-cyan-|bg-\[#|(^|[^a-zA-Z0-9-])glass([^a-zA-Z0-9-]|$)|gradient-text)" "${inc[@]}" "$target")
report "Old dark-theme classes" "Use the tokens: text-ink, text-muted, border-hairline, bg-card, bg-subtle." "$hits"

hits=$(grep -rnE "(^|[^a-zA-Z0-9-])(text|bg|border|ring|fill|stroke|from|via|to|divide|outline|decoration|accent|caret|placeholder|shadow)-(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black)(-[0-9]{2,3})?([^a-zA-Z0-9-]|$)" "${inc[@]}" "$target")
report "Tailwind palette colours" "Palette colours do not follow the theme. Use status-red/amber/emerald, advance, commit, sales, ink, muted." "$hits"

hits=$(grep -rnE "\-\[(#|rgb|rgba|hsl|hsla|oklch)\(?" "${inc[@]}" "$target")
report "Arbitrary colour values" "Arbitrary values may only wrap a token: bg-[var(--overlay)], text-[var(--on-color-red)]." "$hits"

hits=$(grep -rnE "#[0-9a-fA-F]{3}([0-9a-fA-F]{3}([0-9a-fA-F]{2})?)?([^0-9a-zA-Z_-]|$)" "${inc[@]}" "$target" | grep -v "/theme.tsx:.*theme-color")
report "Raw hex colours in TS/TSX" "Hex values live only in src/index.css. Use var(--token) or a Tailwind token class." "$hits"

hits=$(grep -rnE "(^|[^a-zA-Z0-9-])dark:" "${inc[@]}" "$target")
report "dark: variants" "Tokens already swap under [data-theme=\"dark\"]; a dark: variant means a non-token colour." "$hits"

hits=$(grep -rnE "toLocale(Date|Time)String|Intl\.DateTimeFormat|toLocaleString\( *['\"]|Date\([^)]*\)\.toLocaleString|(['\"])(en-GB|en-US|id-ID)(['\"])" "${inc[@]}" "$target")
report "Locale date formatting" "Use formatClock / formatDate / formatDateTime / formatRecent from src/ui/format.ts." "$hits"

hits=$(grep -rnE "<h1([^a-zA-Z]|$)" "${inc[@]}" "$target" | grep -vE "/shell\.tsx:|/pages/login\.tsx:")
report "<h1> in a page" "The top bar already shows the page title (shell.tsx pageTitle). Pages start with a muted caption row." "$hits"

hits=$(grep -rnoE "(^|[^a-zA-Z0-9-])shadow(-(sm|md|lg|xl|2xl|inner))?([\"' \`]|$)" "${inc[@]}" "$target")
report "Default Tailwind shadows" "Depth is a 1px hairline. Only shadow-menu (menus) and shadow-floating (dialogs, toasts, tooltips) exist." "$hits"

hits=$(grep -rnE "font-(bold|extrabold|black)([^a-zA-Z0-9-]|$)" "${inc[@]}" "$target" | grep -v "ITG-Assistant")
report "Weights above 600" "Nothing is bolder than font-semibold except the ITG-Assistant wordmark." "$hits"

hits=$(grep -rnE "(^|[\"' \`])uppercase([\"' \`]|$)" "${inc[@]}" "$target")
report "Uppercase labels" "There are no uppercase labels: 12px / 500 muted, sentence case." "$hits"

hits=$(grep -rnE "from ['\"](react-icons|@heroicons|@mui/icons|@fortawesome|@tabler/icons|@radix-ui/react-icons)" "${inc[@]}" "$target")
report "Icon libraries other than Lucide" "lucide-react is the single icon source." "$hits"

hits=$(grep -rnE "categoryTone|<StatusPill[^>]*>\{[^}]*category\}|(^|[^A-Z_])SALES['\"]?[[:space:]]*:[[:space:]]*['\"](sales|commit|amber|emerald|advance|neutral|red|var\\(|#)" "${inc[@]}" "$target")
report "Category colours" "Use CategoryPill for a label and categoryColor() for a bar or dot; never a local map." "$hits"

hits=$(grep -rnE "inset_[0-9]+px_0_0|bg-gradient|<StatTile[^>]*accent=|<Card [^>]*(icon|spine)=" "${inc[@]}" "$target")
report "Coloured edges, gradients, icons on card titles" "Selected = bg-tint-strong. Cards have a title and nothing else; figures sit in a StatRow." "$hits"

hits=$(grep -rnE "leading-none[^\"'\`]*(truncate|overflow-hidden|line-clamp|text-ellipsis)|(truncate|overflow-hidden|line-clamp|text-ellipsis)[^\"'\`]*leading-none" "${inc[@]}" "$target")
report "leading-none on clipped text" "A 1.0 line box cuts off descenders (g, y, p) once overflow is hidden. Use leading-[1.3] or the type token's line-height." "$hits"

hits=$(grep -rnE "overflow(-x|-y)?-(auto|scroll)" "${inc[@]}" "$target" | grep -vE "scrollbar|fixed inset-0")
report "Scroller without .scrollbar" ".scrollbar is position: relative; without it hidden helpers (sr-only, Radix selects) stretch the whole page into empty space." "$hits"

hits=$(grep -rnE "[a-zA-Z]![\"'\`<]" "${inc[@]}" "$target")
report "Exclamation marks in copy" "Plain, operational copy: no exclamation marks." "$hits"

if printf 'x' | LC_ALL=C.UTF-8 grep -qP 'x' 2>/dev/null; then
  hits=$(LC_ALL=C.UTF-8 grep -rnP "[\x{1F000}-\x{1FAFF}\x{2600}-\x{27BF}\x{2B00}-\x{2BFF}\x{FE0F}]" "${inc[@]}" "$target")
  report "Emoji or glyph icons" "No emoji and no unicode-glyph icons; use a Lucide icon or words." "$hits"
else
  printf '\n[SKIP] Emoji check: this grep has no PCRE/UTF-8 support.\n'
fi

if [ "$found" -eq 0 ]; then
  printf 'check-ui: clean (%s)\n' "${target#$root/}"
  exit 0
fi
printf '\ncheck-ui: findings above. Fix them or, if one is deliberate, say why in the review.\n'
exit 1
