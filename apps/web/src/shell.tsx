import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  ChartColumn,
  CircleDollarSign,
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
  type LucideIcon,
} from "lucide-react";
import { ButtonLink, CountBadge, Dialog, Empty, IconButton, StatusPill } from "./components";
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
      { label: t('AI costs'), to: "/usage", icon: CircleDollarSign, page: "usage" },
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

export function pageTitle(pathname: string, search = "") {
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (item.to === "/" ? pathname === "/" : pathname === item.to || pathname.startsWith(`${item.to}/`)) {
        const channel = item.channels && channelOf(new URLSearchParams(search));
        return channel ? `${item.label} · ${CHANNEL_LABEL[channel]}` : item.label;
      }
    }
  }
  return t('Page not found');
}

// --- page layout ------------------------------------------------------------------------

const FullBleedContext = createContext<((fullBleed: boolean) => void) | null>(null);

/**
 * Call from a page that lays itself out edge to edge under the top bar (the three-pane inbox):
 * the shell then drops its padding and max width while that page is mounted. Such a page is
 * `page-fill` tall (index.css). `immersive`: on a phone one conversation is open, so the top and
 * bottom bar give it the whole screen; the page shows its own way back.
 */
export function useFullBleed(immersive = false) {
  const set = useContext(FullBleedContext);
  useEffect(() => {
    set?.(true);
    return () => set?.(false);
  }, [set]);
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("immersive", immersive);
    return () => document.documentElement.classList.remove("immersive");
  }, [immersive]);
}

// --- sidebar parts ----------------------------------------------------------------------

function Wordmark() {
  return (
    <span className="truncate font-display text-[16px] font-bold leading-[1.3] tracking-[-0.02em] text-on-tint">ITG-Assistant</span>
  );
}

/** Conversations this account has not opened yet, as Gmail shows beside a label. A menu without it still works. */
const useUnread = () => useQuery({ queryKey: ["conversations", "counts"], queryFn: () => api<{ data: ChannelCounts }>("/channels/conversation-counts"), refetchInterval: 30_000 }).data?.data;

function NavItems({ collapsed }: { collapsed?: boolean }) {
  const { user } = useAuth();
  const { pathname, search } = useLocation();
  const channel = channelOf(new URLSearchParams(search));
  const itemClass = (active: boolean) =>
    cn(
      "flex h-8 items-center gap-2.5 rounded-sm px-2.5 font-display text-body leading-none no-underline transition-colors duration-fast ease-standard",
      active ? "hover:text-on-tint" : "hover:bg-brown hover:text-on-brown",
      " hover:no-underline focus-visible:shadow-focus focus-visible:outline-none",
      active ? "bg-tint-strong font-semibold text-on-tint" : "text-muted",
      collapsed && "justify-center px-0",
    );
  const counts = useUnread();
  const visible = (item: NavItem) => !item.page || canOpen(user, item.page);
  const groups = NAV_GROUPS.map((group) => ({ ...group, items: group.items.filter(visible) })).filter((group) => group.items.length);
  return (
    <>
      {groups.map((group, index) => (
        <div key={group.label} className="flex flex-col gap-0.5">
          {collapsed ? (
            index > 0 && <div aria-hidden="true" className="mx-2 my-2 border-t border-hairline" />
          ) : (
            <div className="px-2.5 pb-1.5 pt-4 font-display text-[11px] font-semibold leading-none text-on-brown">{group.label}</div>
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
              const unread = counts?.[value] ?? 0;
              return <Link
                key={value}
                to={`${to}?channel=${value}`}
                aria-current={shown === value ? "page" : undefined}
                aria-label={`${CHANNEL_LABEL[value]} ${label.toLowerCase()}${unread ? `, ${t('{0} unread', unread)}` : ''}`}
                title={[collapsed && CHANNEL_LABEL[value], unread > 0 && t('{0} unread', unread)].filter(Boolean).join(' · ') || undefined}
                className={cn(itemClass(shown === value), !collapsed && "ml-6")}
              >
                <ChannelIcon size={collapsed ? 14 : 16} aria-hidden="true" className="shrink-0" />
                {!collapsed && <span className="min-w-0 flex-1 truncate leading-[1.3]">{CHANNEL_LABEL[value]}</span>}
                {!collapsed && <CountBadge count={unread} max={99} tone="advance" label={t('{0} unread', unread)}/>}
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

/** A limited account sees its departments under its role, so the narrower lists make sense. */
const roleOf = (user: ReturnType<typeof useAuth>["user"]) => user ? `${isLimited(user) ? `${scopeLabel(user)} · ` : ""}${ROLE_LABEL[user.role] ?? user.role}` : "";

function SidebarFooter({ collapsed }: { collapsed?: boolean }) {
  const { user, logout } = useAuth();
  const initials = initialsOf(user?.display_name);
  const role = roleOf(user);
  const avatar = (
    <span
      aria-hidden="true"
      className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-brown-strong text-[11px] font-semibold leading-none text-on-brown"
    >
      {initials}
    </span>
  );
  if (collapsed) {
    return (
      <div className="flex shrink-0 flex-col items-center gap-2 border-t border-hairline px-2 py-3">
        <span title={user ? `${user.display_name} · ${role}\n${user.email}` : undefined}>{avatar}</span>
        <ThemeToggle />
        <IconButton icon={LogOut} label={t('Sign out')} variant="ghost" size={28} onClick={logout} />
      </div>
    );
  }
  return (
    <div className="flex shrink-0 items-center gap-2 border-t border-hairline px-4 py-3">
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

// --- phones and tablets ------------------------------------------------------------------

/** What people open all day, within a thumb's reach; short names, because five share the width. The rest is under More. */
function useBarItems() {
  const { user } = useAuth();
  const all = NAV_GROUPS.flatMap((group) => group.items).filter((item) => !item.page || canOpen(user, item.page));
  const short: Record<string, string> = { "/": t('Overview'), "/conversations": t('Inbox'), "/reporting": t('Reports'), "/department": t('Department'), "/playground": t('Playground') };
  const bar = Object.keys(short).flatMap((to) => all.filter((item) => item.to === to).map((item) => ({ ...item, label: short[to]! }))).slice(0, 4);
  return { bar, rest: all.filter((item) => !bar.some((shown) => shown.to === item.to)) };
}

const isOn = (pathname: string, to: string) => (to === "/" ? pathname === "/" : pathname === to || pathname.startsWith(`${to}/`));

function BottomBar() {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const { bar, rest } = useBarItems();
  const { user, logout } = useAuth();
  // Navigating is the point of the sheet, so it closes itself once the route changes.
  useEffect(() => { setOpen(false); }, [pathname]);
  const tab = (active: boolean) => cn(
    "flex h-[60px] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-sm font-display text-[11px] font-medium leading-[1.3] tracking-tight no-underline hover:no-underline focus-visible:shadow-focus focus-visible:outline-none",
    active ? "text-on-tint hover:text-on-tint" : "text-muted hover:text-ink");
  const counts = useUnread();
  const unread = counts ? counts.email + counts.whatsapp : 0;
  const face = (Icon: LucideIcon, label: string, active: boolean, badge = 0) => <>
    <span className={cn("relative grid h-7 w-14 place-items-center rounded-pill transition-colors duration-fast", active && "bg-tint-strong")}><Icon size={20} aria-hidden="true" />
      <CountBadge count={badge} max={99} tone="advance" label={t('{0} unread', badge)} className="absolute left-8 top-0"/></span>
    <span className="max-w-full truncate">{label}</span>
  </>;
  const elsewhere = !bar.some((item) => isOn(pathname, item.to));
  return <>
    <nav aria-label={t('Main navigation')} className="bottom-bar fixed inset-x-0 bottom-0 z-30 flex border-t border-hairline bg-sidebar px-1 pb-[env(safe-area-inset-bottom)] lg:hidden">
      {bar.map(({ to, label, icon }) => <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => tab(isActive)}>{({ isActive }) => face(icon, label, isActive, to === "/conversations" ? unread : 0)}</NavLink>)}
      <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)} className={tab(elsewhere)}>{face(Menu, t('More'), elsewhere)}</button>
    </nav>
    {open && <Dialog title={t('More')} onClose={() => setOpen(false)}>
      <div className="flex flex-col gap-5">
        <Link to="/settings?tab=account" onClick={() => setOpen(false)} className="flex items-center gap-3 rounded-md bg-brown p-3 text-ink no-underline hover:text-ink hover:no-underline focus-visible:shadow-focus focus-visible:outline-none">
          <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-brown-strong text-body font-semibold text-on-brown">{initialsOf(user?.display_name)}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-body font-semibold leading-[1.4]">{user?.display_name}</span>
            <span className="block truncate text-small text-muted">{roleOf(user)}</span>
          </span>
        </Link>
        <div className="grid grid-cols-3 gap-2">
          {rest.map(({ to, label, icon: Icon }) => <Link key={to} to={to} onClick={() => setOpen(false)} aria-current={isOn(pathname, to) ? "page" : undefined}
            className={cn("flex min-h-[88px] flex-col items-center justify-center gap-2 rounded-md border px-2 py-3 text-center font-display text-small font-medium leading-[1.3] no-underline hover:no-underline focus-visible:shadow-focus focus-visible:outline-none",
              isOn(pathname, to) ? "border-transparent bg-tint-strong text-on-tint hover:text-on-tint" : "border-hairline text-ink hover:text-ink")}>
            <Icon size={20} aria-hidden="true" />{label}
          </Link>)}
        </div>
        <div className="flex items-center gap-3 border-t border-hairline pt-4">
          <LanguageToggle />
          <ThemeToggle size={36} />
          <button type="button" onClick={logout} className="ml-auto inline-flex h-10 items-center gap-2 rounded-sm px-3 font-display text-body font-medium text-ink hover:bg-hover focus-visible:shadow-focus focus-visible:outline-none">
            <LogOut size={16} aria-hidden="true" />{t('Sign out')}
          </button>
        </div>
      </div>
    </Dialog>}
  </>;
}

/** A link to a page this account's role does not have. */
function NoAccess() {
  return <Empty icon={Lock} title={t('Your role does not include this page')} action={<ButtonLink to="/" variant="outline">{t('Go to Overview')}</ButtonLink>} />;
}

/**
 * The app frame: a fixed 228px rail on desktop, a bar along the bottom below `lg`.
 *
 * The breakpoint is expressed only in CSS (`lg:` utilities and `--bottombar` in index.css), never in
 * JavaScript: a value read from `matchMedia` can lag the CSS one and leave the wrong menu on screen.
 */
export function Shell() {
  const [collapsed, setCollapsed] = useState(false);
  const [fullBleed, setFullBleed] = useState(false);
  const location = useLocation();

  const { user } = useAuth();
  const page = pageOf(location.pathname);
  const title = location.pathname === "/settings" && !canOpen(user, "settings") ? t('Your account') : pageTitle(location.pathname, location.search);

  return (
    <FullBleedContext.Provider value={setFullBleed}>
      <div className="flex min-h-dvh bg-page text-ink">
        {/* --- desktop rail: never a dialog, never inert --- */}
        <aside
          id="app-sidebar"
          className={cn(
            "sticky top-0 z-30 hidden h-dvh shrink-0 flex-col border-r border-hairline bg-sidebar transition-[width] duration-fast ease-standard lg:flex",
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

        <main className="flex min-w-0 flex-1 flex-col pb-[var(--bottombar)]">
          <header className="sticky top-0 z-20 flex h-14 [.immersive_&]:max-lg:hidden shrink-0 items-center gap-3 border-b border-hairline bg-page px-4 sm:px-6">
            <h1 className="m-0 min-w-0 flex-1 truncate text-h3 tracking-[-0.01em] text-ink">{title}</h1>
            {canOpen(user, "settings") && <TopbarPills />}
            <LanguageToggle className="shrink-0 max-lg:hidden" />
          </header>
          <div className={cn("min-w-0 flex-1", !fullBleed && "mx-auto w-full max-w-[1600px] p-4 sm:p-6")}>
            {page && !canOpen(user, page) ? <NoAccess /> : <Outlet />}
          </div>
        </main>
        <BottomBar />
      </div>
    </FullBleedContext.Provider>
  );
}
