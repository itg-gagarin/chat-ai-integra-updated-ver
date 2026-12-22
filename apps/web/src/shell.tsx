import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  ChartColumn,
  FlaskConical,
  Gauge,
  GitFork,
  LogOut,
  Mail,
  Menu,
  MessageCircle,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Tags,
  X,
  type LucideIcon,
} from "lucide-react";
import { IconButton, StatusPill, formatDateTime, type PillTone } from "./components";
import { CHANNEL_LABEL, channelOf, type Channel } from "./channels";
import { api, cn } from "./lib";
import { useAuth, type AdminUser } from "./auth";
import { isLimited, scopeLabel } from "./departments";
import { ThemeToggle } from "./theme";
import type { ActivePolicy, PolicyOverview } from "./pages/rules-policy.types";

/** `roles`: only these roles see the item (the API enforces the same). Absent: every role. `channels`: sub-items, the same page for one channel. */
type NavItem = { label: string; to: string; icon: LucideIcon; roles?: ReadonlyArray<AdminUser["role"]>; channels?: ReadonlyArray<{ channel: Channel; icon: LucideIcon }> };

const NAV_GROUPS: ReadonlyArray<{ label: string; items: ReadonlyArray<NavItem> }> = [
  {
    label: "Monitor",
    items: [
      { label: "Overview", to: "/", icon: Gauge },
      {
        label: "Conversations", to: "/conversations", icon: MessagesSquare,
        channels: [{ channel: "email", icon: Mail }, { channel: "whatsapp", icon: MessageCircle }],
      },
      { label: "Reporting", to: "/reporting", icon: ChartColumn },
    ],
  },
  {
    label: "Assistant",
    items: [
      { label: "Playground", to: "/playground", icon: FlaskConical },
      { label: "Category routing", to: "/rules", icon: GitFork },
      { label: "Knowledge base", to: "/knowledge", icon: BookOpen },
      { label: "Label corrections", to: "/label-corrections", icon: Tags, roles: ["SUPER_ADMIN"] },
    ],
  },
  { label: "Workspace", items: [{ label: "Settings", to: "/settings", icon: Settings }] },
];

/** Routes outside the nav (reserved placeholders) still get a title in the top bar. */
const EXTRA_TITLES: Record<string, string> = {
  "/prompts": "Prompt policies",
  "/tools": "Tool registry",
  "/models": "AI models",
  "/handoff": "Human handoff",
  "/usage": "Usage and costs",
  "/logs": "Logs",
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

const ROLE_LABEL: Record<AdminUser["role"], string> = {
  SUPER_ADMIN: "Super admin",
  RULE_EDITOR: "Rule editor",
  KNOWLEDGE_EDITOR: "Knowledge editor",
  ANALYST: "Analyst",
  VIEWER: "Viewer",
};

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
      "flex h-8 items-center gap-2.5 rounded-sm px-2 text-body leading-none no-underline transition-colors duration-fast ease-standard",
      "hover:bg-subtle hover:text-ink hover:no-underline focus-visible:shadow-focus focus-visible:outline-none",
      active ? "bg-subtle font-semibold text-ink" : "font-medium text-muted",
      collapsed && "justify-center px-0",
    );
  const visible = (item: NavItem) => !item.roles || (user ? item.roles.includes(user.role) : false);
  return (
    <>
      {NAV_GROUPS.map((group, index) => (
        <div key={group.label} className="flex flex-col gap-0.5">
          {collapsed ? (
            index > 0 && <div aria-hidden="true" className="mx-2 my-2 border-t border-hairline" />
          ) : (
            <div className="px-2 pb-1.5 pt-3 text-[11px] font-medium leading-none text-muted">{group.label}</div>
          )}
          {group.items.filter(visible).map(({ label, to, icon: Icon, channels }) => {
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
            {channels?.map(({ channel: value, icon: ChannelIcon }) => (
              <Link
                key={value}
                to={`${to}?channel=${value}`}
                aria-current={shown === value ? "page" : undefined}
                aria-label={`${CHANNEL_LABEL[value]} ${label.toLowerCase()}`}
                title={collapsed ? CHANNEL_LABEL[value] : undefined}
                className={cn(itemClass(shown === value), !collapsed && "ml-6")}
              >
                <ChannelIcon size={collapsed ? 14 : 16} aria-hidden="true" className="shrink-0" />
                {!collapsed && <span className="min-w-0 flex-1 truncate leading-[1.3]">{CHANNEL_LABEL[value]}</span>}
              </Link>
            ))}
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
  const role = user ? `${ROLE_LABEL[user.role] ?? user.role}${isLimited(user) ? ` · ${scopeLabel(user)}` : ""}` : "";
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
        <ThemeToggle />
        <IconButton icon={LogOut} label="Sign out" variant="ghost" size={28} onClick={logout} />
      </div>
    );
  }
  return (
    <div className="flex shrink-0 items-center gap-2 border-t border-hairline px-4 py-3">
      {avatar}
      <div className="min-w-0 flex-1" title={user?.email}>
        <div className="truncate text-[12px] font-medium leading-[1.3] text-ink">{user?.display_name}</div>
        <div className="truncate text-[11px] leading-[1.3] text-muted" title={role}>{role}</div>
      </div>
      <ThemeToggle />
      <IconButton icon={LogOut} label="Sign out" variant="ghost" size={28} onClick={logout} />
    </div>
  );
}

// --- top bar ----------------------------------------------------------------------------

function policyPill(active: ActivePolicy | undefined): { tone: PillTone; text: string; title?: string } | null {
  if (!active) return null;
  if (active.degraded_reason) return { tone: "amber", text: "Policy degraded", title: `Running the rule files: ${active.degraded_reason}` };
  if (active.source === "DATABASE" && active.version != null) {
    return {
      tone: "emerald",
      text: `Policy v${active.version} live`,
      title: active.published_at ? `Published ${formatDateTime(active.published_at)}${active.published_by_email ? ` by ${active.published_by_email}` : ""}` : undefined,
    };
  }
  return { tone: "neutral", text: "Rule files live", title: "No policy version is published; the assistant runs the rule files from the repository" };
}

/** Live policy version and testing mode, from the same queries the Rules and Settings pages use. */
function TopbarPills() {
  // Same keys and fetchers as the pages, so a publish or a testing-mode change updates these too.
  const policy = useQuery({ queryKey: ["rule-policy"], queryFn: () => api<PolicyOverview>("/rules/policy") });
  const testing = useQuery({ queryKey: ["testing-mode"], queryFn: () => api<{ data: { enabled: boolean } }>("/settings/testing-mode") });
  const pill = policyPill(policy.data?.active);
  const enabled = testing.data?.data.enabled;
  return (
    <div className="hidden shrink-0 items-center gap-2 sm:flex">
      {pill && (
        <StatusPill tone={pill.tone} dot title={pill.title}>
          {pill.text}
        </StatusPill>
      )}
      {enabled !== undefined && (
        <StatusPill tone={enabled ? "amber" : "neutral"} dot={enabled} title={enabled ? "Only allowlisted numbers are processed" : undefined}>
          {enabled ? "Testing mode on" : "Testing mode off"}
        </StatusPill>
      )}
    </div>
  );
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

  const title = pageTitle(location.pathname, location.search);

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
              label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              variant="ghost"
              size={28}
              className={collapsed ? undefined : "ml-auto"}
              onClick={() => setCollapsed(!collapsed)}
              aria-expanded={!collapsed}
              aria-controls="app-sidebar"
            />
          </div>
          <nav aria-label="Main navigation" className="scrollbar flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-3">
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
          aria-label="Navigation menu"
          inert={!drawerOpen}
          className={cn(
            "fixed inset-y-0 left-0 z-50 flex w-[280px] max-w-[85vw] flex-col border-r border-hairline bg-card shadow-floating transition-transform duration-300 ease-standard lg:hidden",
            !drawerOpen && "-translate-x-full shadow-none",
          )}
        >
          <div className="flex h-14 shrink-0 items-center gap-2 border-b border-hairline px-4">
            <Wordmark />
            <IconButton icon={X} label="Close navigation menu" variant="ghost" size={28} className="ml-auto" onClick={closeDrawer} />
          </div>
          <nav aria-label="Main navigation" className="scrollbar flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-3">
            <NavItems />
          </nav>
          <SidebarFooter />
        </aside>

        <main className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-3 border-b border-hairline bg-card px-4 sm:px-6">
            <IconButton
              ref={menuButtonRef}
              icon={Menu}
              label="Open navigation menu"
              onClick={() => setDrawerOpen(true)}
              aria-expanded={drawerOpen}
              aria-controls="app-drawer"
              className="lg:hidden"
            />
            <h1 className="m-0 min-w-0 flex-1 truncate text-h3 tracking-[-0.01em] text-ink">{title}</h1>
            <TopbarPills />
          </header>
          <div className={cn("min-w-0 flex-1", !fullBleed && "w-full max-w-[1400px] p-4 sm:p-6")}>
            <Outlet />
          </div>
        </main>
      </div>
    </FullBleedContext.Provider>
  );
}
