import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  ChartColumn,
  FlaskConical,
  Gauge,
  GitFork,
  Lock,
  LogOut,
  Mail,
  Menu,
  MessageCircle,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  SlidersHorizontal,
  Tags,
  X,
  type LucideIcon,
} from "lucide-react";
import { ButtonLink, Empty, IconButton, StatusPill } from "./components";
import { CHANNEL_LABEL, channelOf, type Channel, type ChannelCounts } from "./channels";
import { api, cn } from "./lib";
import { useAuth } from "./auth";
import { ROLE_LABEL, canOpen, isLimited, pageOf, scopeLabel, type RestrictedPage } from "./departments";
import { LanguageToggle } from "./language";
import { ThemeToggle } from "./theme";
import type { PolicyOverview } from "./pages/rules-policy.types";
import { t } from './i18n/t.ts';

/** `page`: only for accounts that may open it (the API enforces the same). Absent: every account. `channels`: sub-items, the same page for one channel. */
type NavItem = { label: string; to: string; icon: LucideIcon; page?: RestrictedPage; channels?: ReadonlyArray<{ channel: Channel; icon: LucideIcon }> };

const NAV_GROUPS: ReadonlyArray<{ label: string; items: ReadonlyArray<NavItem> }> = [
  {
    label: t('Monitor'),
    items: [
      { label: t('Overview'), to: "/", icon: Gauge },
      {
        label: t('Conversations'), to: "/conversations", icon: MessagesSquare,
        channels: [{ channel: "email", icon: Mail }, { channel: "whatsapp", icon: MessageCircle }],
      },
      { label: t('Reporting'), to: "/reporting", icon: ChartColumn },
    ],
  },
  {
    label: t('Assistant'),
    items: [
      { label: t('Playground'), to: "/playground", icon: FlaskConical, page: "playground" },
      { label: t('Category routing'), to: "/rules", icon: GitFork, page: "rules" },
      { label: t('Department settings'), to: "/department", icon: SlidersHorizontal, page: "department" },
      { label: t('Knowledge base'), to: "/knowledge", icon: BookOpen },
      { label: t('Label corrections'), to: "/label-corrections", icon: Tags, page: "labels" },
    ],
  },
  { label: t('Workspace'), items: [{ label: t('Settings'), to: "/settings", icon: Settings, page: "settings" }] },
];

/** Routes outside the nav (reserved placeholders) still get a title in the top bar. */
const EXTRA_TITLES: Record<string, string> = {
  "/prompts": t('Prompt policies'),
  "/tools": t('Tool registry'),
  "/models": t('AI models'),
  "/handoff": t('Human handoff'),
  "/usage": t('Usage and costs'),
  "/logs": t('Logs'),
};

export function pageTitle(pathname: string, search = "") {
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (item.to === "/" ? pathname === "/" : pathname === item.to || pathname.startsWith(`${item.to}/`)) {
        const channel = item.channels && channelOf(new URLSearchParams(search));
        return channel ? `${item.label} · ${CHANNEL_LABEL[channel]}` : item.label;
      }
    }
  }
  return EXTRA_TITLES[pathname] ?? "WA Assistant";
}

// --- page layout ------------------------------------------------------------------------

const FullBleedContext = createContext<((fullBleed: boolean) => void) | null>(null);

/**
 * Call from a page that lays itself out edge to edge under the top bar (the three-pane inbox):
 * the shell then drops its 24px padding and 1400px max width while that page is mounted. The
 * content area is `calc(100vh - 56px)` tall below the top bar.
 */
export function useFullBleed() {
  const set = useContext(FullBleedContext);
  useEffect(() => {
    set?.(true);
    return () => set?.(false);
  }, [set]);
}

// --- sidebar parts ----------------------------------------------------------------------

function Wordmark() {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="font-display text-[16px] font-bold leading-none tracking-[-0.02em] text-ink">AI ITG</span>
      <span className="truncate text-[12px] font-medium leading-[1.3] text-muted">WA Assistant</span>
    </div>
  );
}

function NavItems({ collapsed }: { collapsed?: boolean }) {
  const { user } = useAuth();
  const { pathname, search } = useLocation();
  const channel = channelOf(new URLSearchParams(search));
  const itemClass = (active: boolean) =>
    cn(
      "flex h-9 items-center gap-2.5 rounded-sm px-2.5 text-body leading-none no-underline transition-colors duration-fast ease-standard",
      "hover:bg-subtle hover:text-ink hover:no-underline focus-visible:shadow-focus focus-visible:outline-none",
      active ? "bg-subtle font-semibold text-ink" : "font-medium text-muted",
      collapsed && "justify-center px-0",
    );
  // How much came in, as Gmail shows beside a label. A menu without it still works.
  const counts = useQuery({ queryKey: ["conversations", "counts"], queryFn: () => api<{ data: ChannelCounts }>("/channels/conversation-counts"), refetchInterval: 60_000 }).data?.data;
  const visible = (item: NavItem) => !item.page || canOpen(user, item.page);
  const groups = NAV_GROUPS.map((group) => ({ ...group, items: group.items.filter(visible) })).filter((group) => group.items.length);
  return (
    <>
      {groups.map((group, index) => (
        <div key={group.label} className="flex flex-col gap-0.5">
          {collapsed ? (
            index > 0 && <div aria-hidden="true" className="mx-2 my-2 border-t border-hairline" />
          ) : (
            <div className="px-2.5 pb-1.5 pt-4 text-[11px] font-medium leading-none text-muted">{group.label}</div>
          )}
          {group.items.map(({ label, to, icon: Icon, channels }) => {
            // On a sub-item only that one is marked, so the menu says which list is on screen.
            const shown = channels && (pathname === to || pathname.startsWith(`${to}/`)) ? channel : null;
            return (
            <div key={to} className="flex flex-col gap-0.5">
            <NavLink
              to={to}
              end={to === "/"}
              title={collapsed ? label : undefined}
              // The text disappears when collapsed; the name must not disappear with it.
              aria-label={collapsed ? label : undefined}
              aria-current={shown ? "true" : undefined}
              className={({ isActive }) => itemClass(isActive && !shown)}
            >
              <Icon size={16} aria-hidden="true" className="shrink-0" />
              {!collapsed && <span className="min-w-0 flex-1 truncate leading-[1.3]">{label}</span>}
            </NavLink>
            {channels?.map(({ channel: value, icon: ChannelIcon }) => {
              const received = counts && t('{0} messages from customers in {1} conversations', counts[value].messages.toLocaleString(), counts[value].conversations.toLocaleString());
              return <Link
                key={value}
                to={`${to}?channel=${value}`}
                aria-current={shown === value ? "page" : undefined}
                aria-label={`${CHANNEL_LABEL[value]} ${label.toLowerCase()}${received ? `, ${received}` : ''}`}
                title={collapsed ? [CHANNEL_LABEL[value], received].filter(Boolean).join('\n') : received}
                className={cn(itemClass(shown === value), !collapsed && "ml-6")}
              >
                <ChannelIcon size={collapsed ? 14 : 16} aria-hidden="true" className="shrink-0" />
                {!collapsed && <span className="min-w-0 flex-1 truncate leading-[1.3]">{CHANNEL_LABEL[value]}</span>}
                {!collapsed && counts && <span aria-hidden="true" className="shrink-0 text-caption font-medium leading-[1.3] tabular-nums text-muted">{counts[value].messages.toLocaleString()}</span>}
              </Link>;
            })}
            </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

function initialsOf(name: string | undefined) {
  return (
    name
      ?.split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0])
      .join("")
      .toUpperCase() || "AI"
  );
}

function SidebarFooter({ collapsed }: { collapsed?: boolean }) {
  const { user, logout } = useAuth();
  const initials = initialsOf(user?.display_name);
  // A limited account sees its departments under its role, so the narrower lists make sense.
  const role = user ? `${isLimited(user) ? `${scopeLabel(user)} · ` : ""}${ROLE_LABEL[user.role] ?? user.role}` : "";
  const avatar = (
    <span
      aria-hidden="true"
      className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-subtle text-[11px] font-semibold leading-none text-muted"
    >
      {initials}
    </span>
  );
  if (collapsed) {
    return (
      <div className="flex shrink-0 flex-col items-center gap-2 border-t border-hairline px-2 py-3">
        <span title={user ? `${user.display_name} · ${role}\n${user.email}` : undefined}>{avatar}</span>
        <LanguageToggle className="flex-col" />
        <ThemeToggle />
        <IconButton icon={LogOut} label={t('Sign out')} variant="ghost" size={28} onClick={logout} />
      </div>
    );
  }
  return (
    <div className="flex shrink-0 flex-col gap-3 border-t border-hairline px-4 py-3">
    <div className="flex items-center justify-between gap-2">
      <span className="text-label text-muted">{t('Language')}</span>
      <LanguageToggle />
    </div>
    <div className="flex items-center gap-2">
      <Link to="/settings?tab=account" title={t('{0}\nYour account', user?.email ?? "")}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-ink no-underline hover:no-underline focus-visible:shadow-focus focus-visible:outline-none">
        {avatar}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12px] font-medium leading-[1.3] text-ink">{user?.display_name}</span>
          <span className="block truncate text-[11px] leading-[1.3] text-muted" title={role}>{role}</span>
        </span>
      </Link>
      <ThemeToggle />
      <IconButton icon={LogOut} label={t('Sign out')} variant="ghost" size={28} onClick={logout} />
    </div>
    </div>
  );
}

// --- top bar ----------------------------------------------------------------------------

/** Only what changes how messages are handled right now: testing mode, or a policy that cannot run. */
function TopbarPills() {
  // Same keys and fetchers as the pages, so a publish or a testing-mode change updates these too.
  const policy = useQuery({ queryKey: ["rule-policy"], queryFn: () => api<PolicyOverview>("/rules/policy") });
  const testing = useQuery({ queryKey: ["testing-mode"], queryFn: () => api<{ data: { enabled: boolean } }>("/settings/testing-mode") });
  const degraded = policy.data?.active.degraded_reason;
  return (
    <div className="flex shrink-0 items-center gap-2">
      {degraded && <StatusPill tone="amber" dot title={t('Running the rule files: {0}', degraded)}>{t('Policy degraded')}</StatusPill>}
      {testing.data?.data.enabled && <StatusPill tone="amber" dot title={t('Only listed numbers are answered')}>{t('Testing mode on')}</StatusPill>}
    </div>
  );
}

/** A link to a page this account's role does not have. */
function NoAccess() {
  return <Empty icon={Lock} title={t('Your role does not include this page')} action={<ButtonLink to="/" variant="outline">{t('Go to Overview')}</ButtonLink>} />;
}

/**
 * The app frame: a fixed 228px rail on desktop, an off-canvas drawer below `lg`.
 *
 * The breakpoint is expressed only in CSS (`lg:` utilities and one media query for the scroll
 * lock). An earlier version decided in JavaScript via `matchMedia` and put `role="dialog"` and
 * `inert` on a single shared element; when the JS value lagged the CSS one — which happens under
 * device emulation, and on any browser that resizes without firing the event — the desktop sidebar
 * rendered `inert` and became completely unusable. Two elements, each with fixed semantics and
 * `display` controlled by CSS, cannot drift: on desktop the drawer is `display:none` and therefore
 * out of the accessibility tree and the tab order regardless of what React thinks.
 */
export function Shell() {
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [fullBleed, setFullBleed] = useState(false);
  const location = useLocation();

  const drawerRef = useRef<HTMLElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasOpen = useRef(false);

  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  // Navigating is the whole point of the drawer, so it closes itself once the route changes.
  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname, location.search]);

  // The lock is a class, not an inline style: the media query in index.css means it simply does
  // not apply at desktop widths, so a drawer left open while the window grows cannot strand the
  // page with `overflow: hidden`.
  useEffect(() => {
    document.body.classList.toggle("drawer-open", drawerOpen);
    return () => document.body.classList.remove("drawer-open");
  }, [drawerOpen]);

  /** True only when the drawer is really on screen — false when CSS has hidden it on desktop. */
  const drawerVisible = () => Boolean(drawerRef.current?.offsetParent);

  // Escape closes, Tab stays inside: a drawer you can tab out of leaves focus on content the
  // backdrop has visually covered.
  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!drawerVisible()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        setDrawerOpen(false);
        return;
      }
      if (event.key !== "Tab" || !drawerRef.current) return;
      const focusable = drawerRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen]);

  // Focus moves into the drawer on open and back to the button that opened it on close, so keyboard
  // and screen-reader users are not dropped at the top of the document. `wasOpen` keeps this from
  // stealing focus on first render, when the drawer has never been opened.
  useEffect(() => {
    if (drawerOpen) {
      wasOpen.current = true;
      if (drawerVisible()) {
        drawerRef.current?.querySelector<HTMLElement>("a[href], button")?.focus();
      }
    } else if (wasOpen.current) {
      menuButtonRef.current?.focus({ preventScroll: true });
    }
  }, [drawerOpen]);

  const { user } = useAuth();
  const page = pageOf(location.pathname);
  const title = location.pathname === "/settings" && !canOpen(user, "settings") ? t('Your account') : pageTitle(location.pathname, location.search);

  return (
    <FullBleedContext.Provider value={setFullBleed}>
      <div className="flex min-h-screen bg-page text-ink">
        {/* --- desktop rail: never a dialog, never inert --- */}
        <aside
          id="app-sidebar"
          className={cn(
            "sticky top-0 z-30 hidden h-screen shrink-0 flex-col border-r border-hairline bg-card transition-[width] duration-fast ease-standard lg:flex",
            collapsed ? "lg:w-16" : "lg:w-sidebar",
          )}
        >
          <div className={cn("flex h-14 shrink-0 items-center gap-2 border-b border-hairline", collapsed ? "justify-center px-2" : "px-4")}>
            {!collapsed && <Wordmark />}
            <IconButton
              icon={collapsed ? PanelLeftOpen : PanelLeftClose}
              // The label lives on the button: an icon-only control needs its name spelled out.
              label={collapsed ? t('Expand sidebar') : t('Collapse sidebar')}
              variant="ghost"
              size={28}
              className={collapsed ? undefined : "ml-auto"}
              onClick={() => setCollapsed(!collapsed)}
              aria-expanded={!collapsed}
              aria-controls="app-sidebar"
            />
          </div>
          <nav aria-label={t('Main navigation')} className="scrollbar flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-3">
            <NavItems collapsed={collapsed} />
          </nav>
          <SidebarFooter collapsed={collapsed} />
        </aside>

        {/* --- mobile drawer: display:none at lg and above, so desktop never sees these semantics --- */}
        {drawerOpen && <div className="fixed inset-0 z-40 bg-[var(--overlay)] lg:hidden" onClick={closeDrawer} aria-hidden="true" />}
        <aside
          id="app-drawer"
          ref={drawerRef}
          role="dialog"
          aria-modal={drawerOpen}
          aria-label={t('Navigation menu')}
          inert={!drawerOpen}
          className={cn(
            "fixed inset-y-0 left-0 z-50 flex w-[280px] max-w-[85vw] flex-col border-r border-hairline bg-card shadow-floating transition-transform duration-300 ease-standard lg:hidden",
            !drawerOpen && "-translate-x-full shadow-none",
          )}
        >
          <div className="flex h-14 shrink-0 items-center gap-2 border-b border-hairline px-4">
            <Wordmark />
            <IconButton icon={X} label={t('Close navigation menu')} variant="ghost" size={28} className="ml-auto" onClick={closeDrawer} />
          </div>
          <nav aria-label={t('Main navigation')} className="scrollbar flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-3">
            <NavItems />
          </nav>
          <SidebarFooter />
        </aside>

        <main className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-3 border-b border-hairline bg-card px-4 sm:px-6">
            <IconButton
              ref={menuButtonRef}
              icon={Menu}
              label={t('Open navigation menu')}
              onClick={() => setDrawerOpen(true)}
              aria-expanded={drawerOpen}
              aria-controls="app-drawer"
              className="lg:hidden"
            />
            <h1 className="m-0 min-w-0 flex-1 truncate text-h3 tracking-[-0.01em] text-ink">{title}</h1>
            {canOpen(user, "settings") && <TopbarPills />}
          </header>
          <div className={cn("min-w-0 flex-1", !fullBleed && "w-full max-w-[1400px] p-4 sm:p-6")}>
            {page && !canOpen(user, page) ? <NoAccess /> : <Outlet />}
          </div>
        </main>
      </div>
    </FullBleedContext.Provider>
  );
}
