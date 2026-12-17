import { lazy, Suspense, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { PageTransition, setAppReduceMotion, useAppReduceMotion } from "../../motion";
import {
  Accessibility,
  Check,
  ChevronDown,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  PlayCircle,
  QrCode,
  Sun,
} from "lucide-react";
import { useDemo } from "../../demo/DemoTour";
import { personaFor, useAuth, type Role } from "../../auth";
import { useTheme, type Theme } from "../../theme";
import { api, type ApplicantSummary } from "../../api";
import { SetuMark } from "../../design/logo";
import { flatNav, ROLE_LABEL, ROLE_META, ROLE_NAV, roleHome, type NavGroup } from "../../navigation";
import {
  CommandPalette,
  Dialog,
  Drawer,
  Popover,
  Switch,
  type CommandItem,
} from "../ui";
import { prefetchResult, ScreenFallback } from "../../routes";
import { ConstellationField } from "./ConstellationField";
import { ILLUSTRATIONS } from "../../brand/illustrations";
import { caseLabel } from "../../lib/ids";
import { platformNav } from "../../platform/navigation";
import { usePlatformAccess } from "../../platform/Access";
import { navEntries, navSimplified, type NavEntry } from "../../navModel";
import { HubTabs, SimpleSidebarNav } from "./SimpleNav";
import { ASK_SETU_EVENT, AskSetu } from "./AskSetu";
import { LanguageMenu } from "./LanguageMenu";

const PLATFORM_ROLE_LABEL: Record<string, string> = {
  officer: "Loan officer", supervisor: "Supervisor", compliance: "Compliance officer", admin: "Administrator",
};

// Loaded when needed, not with the shell: the demo QR (and its encoder) opens in a dialog,
// speech is only cancelled once something spoke, and a #anchor pulse needs a hash.
const QrCard = lazy(() => import("../../demo/QrCard").then((mod) => ({ default: mod.QrCard })));

type Density = "comfortable" | "compact";
type TextSize = "a" | "a-plus" | "a-plus-plus";

const STORAGE = {
  density: "creditsetu-density",
  textSize: "creditsetu-text-size",
  voice: "creditsetu-voice",
} as const;

const TEXT_SIZES: { value: TextSize; label: string }[] = [
  { value: "a", label: "A" },
  { value: "a-plus", label: "A+" },
  { value: "a-plus-plus", label: "A++" },
];

const DENSITIES: { value: Density; label: string }[] = [
  { value: "compact", label: "Compact" },
  { value: "comfortable", label: "Comfortable" },
];

function readStored<T extends string>(key: string, allowed: readonly T[]): T | null {
  try {
    const value = localStorage.getItem(key);
    return value && (allowed as readonly string[]).includes(value) ? (value as T) : null;
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage may be unavailable in private mode */
  }
}

function defaultDensity(role: Role): Density {
  return role === "applicant" ? "comfortable" : "compact";
}

function initials(name: string): string {
  const parts = name.replace(/^Dr\.\s*/i, "").split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] ?? "G") + (parts[1]?.[0] ?? "");
}

interface Preferences {
  textSize: TextSize;
  setTextSize: (value: TextSize) => void;
  voice: boolean;
  setVoice: (value: boolean) => void;
  density: Density;
  setDensity: (value: Density) => void;
}

export function AppShell() {
  const { status, session } = useAuth();
  if (status === "loading") return <ScreenFallback />;
  return <AppShellReady role={session?.role ?? "applicant"} />;
}

function AppShellReady({ role }: { role: Role }) {
  const [chosenDensity, setChosenDensity] = useState<Density | null>(() =>
    readStored(STORAGE.density, ["comfortable", "compact"] as const),
  );
  const density = chosenDensity ?? defaultDensity(role);
  const [textSize, setTextSizeState] = useState<TextSize>(
    () => readStored(STORAGE.textSize, TEXT_SIZES.map((item) => item.value)) ?? "a",
  );
  const [voice, setVoiceState] = useState<boolean>(
    () => readStored(STORAGE.voice, ["on", "off"] as const) === "on",
  );

  function setTextSize(value: TextSize) {
    setTextSizeState(value);
    writeStored(STORAGE.textSize, value);
  }

  function setDensity(value: Density) {
    setChosenDensity(value);
    writeStored(STORAGE.density, value);
  }

  function setVoice(value: boolean) {
    setVoiceState(value);
    writeStored(STORAGE.voice, value ? "on" : "off");
    if (!value) void import("../../lib/tts").then((mod) => mod.getTTS().cancel());
  }

  // Density is reflected on <html> as well so portalled surfaces inherit the
  // same control sizing as the shell. The wrapper below also carries it.
  useEffect(() => {
    document.documentElement.dataset.density = density;
    return () => {
      delete document.documentElement.dataset.density;
    };
  }, [density]);

  useEffect(() => {
    document.documentElement.dataset.voice = voice ? "on" : "off";
  }, [voice]);

  const prefs: Preferences = {
    textSize,
    setTextSize,
    voice,
    setVoice,
    density,
    setDensity,
  };

  return (
    <div
      className={`cs-app cs-app--${role}`}
      data-density={density}
      data-text-size={textSize}
    >
      <a className="cs-skip-link" href="#main">
        Skip to content
      </a>
      <ConstellationField />
      {role === "applicant" ? <ApplicantChrome prefs={prefs} /> : <WorkspaceChrome role={role} prefs={prefs} />}
    </div>
  );
}

/* ------------------------------------------------------------------ Applicant */

/** Applicant navigation in the active language (appNav.* keys; English labels as fallback). */
function useApplicantNav(): NavGroup[] {
  const { t } = useTranslation();
  return ROLE_NAV.applicant.map((group) => ({
    ...group,
    label: t(`appNav.${group.label.toLowerCase()}`, { defaultValue: group.label }),
    items: group.items.map((item) => ({
      ...item,
      label: t(`appNav.${item.to.replace(/^\//, "")}`, { defaultValue: item.label }),
    })),
  }));
}

/** Simplified applicant entries with translated labels ("My business" only when signed in). */
function useApplicantEntries(signedIn: boolean): NavEntry[] {
  const { t } = useTranslation();
  const tabLabel: Record<string, string> = {
    "/registry": t("platformNav.registry"),
    "/portfolio": t("platformNav.financing"),
    "/economy": t("platformNav.news"),
  };
  return navEntries("applicant")
    .filter((entry) => signedIn || !entry.menu)
    .map((entry) => ({
      ...entry,
      label: entry.menu
        ? t("appNav.business", { defaultValue: entry.label })
        : t(`appNav.${entry.id}`, { defaultValue: entry.label }),
      tabs: entry.tabs.map((tab) => ({ ...tab, label: tabLabel[tab.to] ?? tab.label })),
    }));
}

function ApplicantChrome({ prefs }: { prefs: Preferences }) {
  const { t } = useTranslation();
  const [navOpen, setNavOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const { theme } = useTheme();
  const logoVariant = theme === "night" ? "dark" : "light";
  const applicationGroups = useApplicantNav();
  const { session } = useAuth();
  const additional = session ? platformNav("applicant") : [];
  const itemsByRoute = additional.flatMap(group => group.items);
  const registry = itemsByRoute.find(item => item.to === "/registry");
  const portfolio = itemsByRoute.find(item => item.to === "/portfolio");
  const primary = applicationGroups.map(group => ({
    ...group,
    items: group.items.flatMap(item => {
      const extra = item.to === "/home" ? registry : item.to === "/improve" ? portfolio : undefined;
      return extra ? [item, {...extra,label:t(extra.to === "/registry" ? "platformNav.registry" : "platformNav.portfolio")}] : [item];
    }),
  }));
  const classicGroups = [...primary, ...additional.map(group => ({
    ...group,
    items: group.items.filter(item => !["/registry", "/portfolio", "/economy", "/regulatory"].includes(item.to)),
  })).filter(group => group.items.length)];
  // Simplified navigation: the six applicant pages, plus "My business" (registry, loans and
  // repayments, newsroom) as one hub. The classic set stays behind ?nav=classic.
  const simple = navSimplified();
  const entries = useApplicantEntries(Boolean(session));
  const businessEntry = entries.find(entry => entry.menu);
  const drawerGroups: NavGroup[] = simple
    ? [
        { label: applicationGroups[0].label, items: entries.filter(entry => !entry.menu).map(entry => ({ to: entry.to, label: entry.label, Icon: entry.Icon, description: "" })) },
        ...(businessEntry ? [{ label: businessEntry.label, items: businessEntry.tabs.map(tab => ({ to: tab.to, label: tab.label, Icon: businessEntry.Icon, description: "" })) }] : []),
      ]
    : classicGroups;
  const tabbar = entries.filter(entry => ["home", "result", "improve", "passport", "help"].includes(entry.id));
  const commands: CommandItem[] = drawerGroups.flatMap(group =>
    group.items.map(item => ({ id: item.to, label: item.label, hint: group.label })));

  useEffect(() => {
    setNavOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const id = location.hash.replace(/^#/, "");
    if (!id) return;
    const timer = window.setTimeout(() => {
      void import("../../lib/assistant").then((mod) => mod.pulseDashboardElement(id));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [location.pathname, location.hash]);

  return (
    <div className="cs-workspace">
      <aside className="cs-sidebar" aria-label={t("appNav.portal")}>
        <SidebarBrand to="/home" />
        {simple ? <SimpleSidebarNav entries={entries} /> : <NavGroups groups={classicGroups} />}
        {session ? <SidebarHelp /> : null}
      </aside>

      <div className="cs-workspace__col">
        <header className="cs-workspace__topbar cs-topbar cs-applicant__bar">
          <button
            className="cs-icon-btn cs-workspace__menu-btn"
            type="button"
            aria-label={t("appNav.openMenu")}
            aria-haspopup="dialog"
            onClick={() => setNavOpen(true)}
          >
            <Menu aria-hidden="true" focusable="false" size={20} />
          </button>
          <Link className="cs-workspace__brand" to="/home" aria-label="CreditSetu">
            <SetuMark size={28} variant={logoVariant} title="CreditSetu" />
            <span className="cs-shell__brand-name">CreditSetu</span>
          </Link>
          <div className="cs-workspace__cmd">
            <CommandPalette
              items={commands}
              onSelect={item => navigate(item.id)}
              shortcut
              triggerLabel={t("appNav.search")}
              placeholder={t("appNav.searchHint")}
            />
          </div>
          <div className="cs-workspace__actions cs-topbar__actions">
            <LanguageMenu />
            <ThemeButton />
            <AccessibilityMenu prefs={prefs} />
            <AvatarMenu />
          </div>
        </header>


        <main className="cs-app__main cs-workspace__main" id="main" tabIndex={-1}>
          <div className="cs-page-frame">
            {simple ? <HubTabs entries={entries} /> : null}
            <PageTransition />
          </div>
        </main>
      </div>

      <nav className="cs-tabbar" aria-label={t("appNav.tabs")}>
        {tabbar.map(({ id, to, label, Icon }) => (
          <NavLink key={id} className="cs-tabbar__link" to={to}
            onPointerEnter={to === "/result" ? prefetchResult : undefined}>
            <Icon aria-hidden="true" focusable="false" size={20} />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>

      {session ? <AskSetu role="applicant" /> : null}
      <NavDrawer
        open={navOpen}
        onClose={() => setNavOpen(false)}
        title={t("appNav.menu")}
        groups={drawerGroups}
      />
    </div>
  );
}

/* ------------------------------------------------------------- Shell pieces */

function SidebarBrand({ to }: { to: string }) {
  const { theme } = useTheme();
  return (
    <Link className="cs-sidebar__brand" to={to}>
      <SetuMark size={34} variant={theme === "night" ? "dark" : "light"} title="" />
      <span className="cs-sidebar__text">CreditSetu</span>
    </Link>
  );
}

/** The Setu mascot at the foot of the applicant sidebar: one press opens Ask Setu. */
function SidebarHelp() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  // Where the assistant is already the page, the card would open a second copy of it.
  if (pathname === "/help" || pathname === "/copilot") return null;
  return (
    <button type="button" className="cs-sidehelp" aria-haspopup="dialog"
      onClick={() => window.dispatchEvent(new Event(ASK_SETU_EVENT))}>
      <img src={ILLUSTRATIONS.copilotMascot.src} alt="" width={72} height={72} loading="lazy" />
      <strong>{t("appNav.helpTitle")}</strong>
      <span>{t("appNav.helpBody")}</span>
    </button>
  );
}

function ThemeButton() {
  const { t } = useTranslation();
  const { theme, toggleTheme } = useTheme();
  const Icon = theme === "day" ? Moon : Sun;
  const label = t(theme === "day" ? "appNav.themeNight" : "appNav.themeDay");
  return (
    <button type="button" className="cs-themebtn" aria-label={label} title={label} onClick={toggleTheme}>
      <Icon aria-hidden="true" focusable="false" size={18} />
    </button>
  );
}

/* ------------------------------------------------------------------ Workspace */

function officerNavigation(platformGroups: NavGroup[]): NavGroup[] {
  const [workspace, governance] = ROLE_NAV.officer;
  const settings = governance.items.find(item => item.to === "/officer/settings");
  const explore = platformGroups.find(group => group.label === "Explore");
  const regulatory = explore?.items.find(item => item.to === "/regulatory");
  const admin = platformGroups.find(group => group.label === "Manage & Admin");
  const business = platformGroups.filter(group => group.label === "Business & Lending" || group.label === "Analyse");

  return [
    workspace,
    ...business,
    {
      ...governance,
      items: [...governance.items.filter(item => item !== settings), ...(regulatory ? [regulatory] : []), ...(admin?.items ?? [])],
    },
    ...(explore ? [{ ...explore, items: explore.items.filter(item => item !== regulatory) }] : []),
    ...(settings ? [{ label: "Settings", items: [settings] }] : []),
  ];
}

function WorkspaceChrome({ role, prefs }: { role: Role; prefs: Preferences }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [cases, setCases] = useState<ApplicantSummary[]>([]);
  const location = useLocation();
  const navigate = useNavigate();
  const { theme, toggleTheme } = useTheme();
  const logoVariant = theme === "night" ? "dark" : "light";
  const platformIdentity = usePlatformAccess();
  const extraGroups = platformNav(role, platformIdentity?.data?.role);
  const groups = role === "officer" ? officerNavigation(extraGroups) : [...ROLE_NAV[role], ...extraGroups];
  const simple = navSimplified();
  const entries = navEntries(role, platformIdentity?.data?.role);
  // The command palette lists every page: each entry, and each tab of each hub.
  const pages = simple
    ? entries.flatMap((entry) =>
        entry.tabs.length
          ? entry.tabs.map((tab) => ({ to: tab.to, label: `${entry.label}: ${tab.label}` }))
          : [{ to: entry.to, label: entry.label }],
      )
    : [...flatNav(role), ...extraGroups.flatMap((group) => group.items)];

  const commands: CommandItem[] = [
    ...pages.map((item) => ({
      id: item.to,
      label: item.label,
      hint: ROLE_LABEL[role],
    })),
    ...(role === "officer"
      ? cases
          .filter((row) => row.latest)
          .slice(0, 150)
          .map((row) => ({
            id: `/officer/queue?case=${row.applicant_id}`,
            label: `Open case ${caseLabel(row.reference, row.applicant_id, "")}`,
            hint: "Jump to case",
          }))
      : []),
    ...(role === "officer"
      ? [
          { id: "action:theme", label: "Switch theme", hint: theme === "night" ? "Day" : "Night" },
          { id: "action:export-queue", label: "Export queue CSV", hint: "Download" },
          { id: "action:memo", label: "Open decision memo", hint: "Officer" },
        ]
      : []),
  ];

  // Cases are only fetched for officers, and refreshed when the route changes so
  // a newly scored case shows up in the palette.
  useEffect(() => {
    if (role !== "officer") {
      setCases([]);
      return;
    }
    let alive = true;
    api
      .applicants(200)
      .then((rows) => {
        if (alive) setCases(rows);
      })
      .catch(() => {
        /* the palette still works for pages and actions */
      });
    return () => {
      alive = false;
    };
  }, [role, location.pathname]);

  function runCommand(item: CommandItem) {
    if (item.id === "action:theme") {
      toggleTheme();
      return;
    }
    if (item.id === "action:export-queue") {
      navigate("/officer/queue?export=1");
      return;
    }
    if (item.id === "action:memo") {
      navigate("/officer/memo");
      return;
    }
    navigate(item.id);
  }

  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  return (
    <div className="cs-workspace">
      <aside className="cs-sidebar" aria-label={`${ROLE_LABEL[role]} navigation`}>
        <SidebarBrand to={roleHome(role)} />
        {simple ? <SimpleSidebarNav entries={entries} /> : <NavGroups groups={groups} />}
      </aside>

      <div className="cs-workspace__col">
        <header className="cs-workspace__topbar">
          <button
            className="cs-icon-btn cs-workspace__menu-btn"
            type="button"
            aria-label="Open menu"
            aria-haspopup="dialog"
            onClick={() => setDrawerOpen(true)}
          >
            <Menu aria-hidden="true" focusable="false" size={20} />
          </button>

          <Link className="cs-workspace__brand" to={roleHome(role)} aria-label="CreditSetu home">
            <SetuMark size={28} variant={logoVariant} title="CreditSetu" />
            <span className="cs-shell__brand-name">CreditSetu</span>
          </Link>

          <div className="cs-workspace__cmd">
            <CommandPalette
              items={commands}
              onSelect={runCommand}
              shortcut
              triggerLabel="Search"
              placeholder="Search pages and actions…"
            />
          </div>

          <div className="cs-workspace__actions">
            <LanguageMenu />
            <ThemeButton />
            <AccessibilityMenu prefs={prefs} />
            <AvatarMenu />
          </div>
        </header>


        <main className="cs-app__main cs-workspace__main" id="main" tabIndex={-1}>
          <div className="cs-page-frame">
            {simple ? <HubTabs entries={entries} /> : null}
            <PageTransition />
          </div>
        </main>
      </div>

      {simple ? (
        <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} title={`${ROLE_LABEL[role]} menu`}>
          <SimpleSidebarNav entries={entries} variant="drawer" onNavigate={() => setDrawerOpen(false)} />
        </Drawer>
      ) : (
        <NavDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          title={`${ROLE_LABEL[role]} menu`}
          groups={groups}
        />
      )}
      <AskSetu role={role} />
    </div>
  );
}

function NavGroups({ groups }: { groups: NavGroup[] }) {
  return (
    <nav className="cs-sidebar__nav" aria-label="Primary">
      {groups.map((group) => (
        <div className="cs-sidebar__group" key={group.label}>
          <p className="cs-sidebar__label">{group.label}</p>
          {group.items.map((item) => {
            const { Icon } = item;
            return (
              <NavLink
                key={item.to}
                className="cs-sidebar__link"
                to={item.to}
                title={item.label}
              >
                <Icon aria-hidden="true" focusable="false" size={18} />
                <span className="cs-sidebar__text">{item.label}</span>
                {item.readOnly ? <span className="cs-sidebar__tag">Read only</span> : null}
              </NavLink>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

function NavDrawer({
  open,
  onClose,
  title,
  groups,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  groups: NavGroup[];
}) {
  return (
    <Drawer open={open} onClose={onClose} title={title}>
      <nav className="cs-drawer-nav" aria-label="Primary">
        {groups.map((group) => (
          <div className="cs-drawer-nav__group" key={group.label}>
            <p className="cs-drawer-nav__label">{group.label}</p>
            {group.items.map((item) => {
              const { Icon } = item;
              return (
                <NavLink
                  key={item.to}
                  className="cs-drawer-nav__link"
                  to={item.to}
                  onClick={onClose}
                >
                  <Icon aria-hidden="true" focusable="false" size={20} />
                  <span>{item.label}</span>
                  {item.readOnly ? <span className="cs-sidebar__tag">Read only</span> : null}
                </NavLink>
              );
            })}
          </div>
        ))}
      </nav>
    </Drawer>
  );
}

/* --------------------------------------------------------------- Preferences */


function AccessibilityMenu({ prefs }: { prefs: Preferences }) {
  const { theme, setTheme } = useTheme();

  return (
    <Popover
      label={
        <>
          <Accessibility aria-hidden="true" focusable="false" size={18} />
          <span className="cs-shell__label">Accessibility</span>
        </>
      }
      ariaLabel="Accessibility"
      title="Accessibility"
    >
      <div className="cs-shell__prefs">
        <div className="cs-shell__pref">
          <p className="cs-shell__pref-label">Text size</p>
          <div className="cs-density" role="group" aria-label="Text size">
            {TEXT_SIZES.map((size) => (
              <button
                key={size.value}
                className="cs-density__btn"
                type="button"
                aria-pressed={prefs.textSize === size.value}
                onClick={() => prefs.setTextSize(size.value)}
              >
                {size.label}
              </button>
            ))}
          </div>
        </div>

        <div className="cs-shell__pref">
          <p className="cs-shell__pref-label">Theme</p>
          <div className="cs-density" role="group" aria-label="Theme">
            <ThemeChoice theme="day" current={theme} onSelect={setTheme} Icon={Sun} />
            <ThemeChoice theme="night" current={theme} onSelect={setTheme} Icon={Moon} />
          </div>
        </div>

        <div className="cs-shell__pref">
          <p className="cs-shell__pref-label">Controls</p>
          <div className="cs-density" role="group" aria-label="Control density">
            {DENSITIES.map((density) => (
              <button
                key={density.value}
                className="cs-density__btn"
                type="button"
                aria-pressed={prefs.density === density.value}
                onClick={() => prefs.setDensity(density.value)}
              >
                {density.label}
              </button>
            ))}
          </div>
        </div>

        <Switch
          label="Voice"
          description="Read pages aloud where supported"
          checked={prefs.voice}
          onChange={prefs.setVoice}
        />
        <ReduceMotionSwitch />
      </div>
    </Popover>
  );
}

/** In-app reduced motion, persisted; combined with the OS setting (src/motion/preferences). */
function ReduceMotionSwitch() {
  const on = useAppReduceMotion();
  return (
    <Switch
      label="Reduce motion"
      description="Instant changes, no animation (your device setting also applies)"
      checked={on}
      onChange={setAppReduceMotion}
    />
  );
}

function ThemeChoice({
  theme,
  current,
  onSelect,
  Icon,
}: {
  theme: Theme;
  current: Theme;
  onSelect: (value: Theme) => void;
  Icon: typeof Sun;
}) {
  return (
    <button
      className="cs-density__btn"
      type="button"
      aria-pressed={current === theme}
      onClick={() => onSelect(theme)}
    >
      <Icon aria-hidden="true" focusable="false" size={14} />
      {theme === "day" ? "Day" : "Night"}
    </button>
  );
}

/* -------------------------------------------------------------- Avatar menu */

function AvatarMenu() {
  const { session, demoLogin, logout } = useAuth();
  const demo = useDemo();
  const [open, setOpen] = useState(false);
  const [qr, setQr] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const buttonId = useId();
  const navigate = useNavigate();

  const displayName = session?.name ?? "Guest";
  const role = session?.role;
  // Staff share the desktop role "officer"; their platform role (loan officer, supervisor,
  // compliance officer, administrator) is what decides what they can do, so show that.
  const platformRole = usePlatformAccess()?.data?.role;
  const roleLabel = role === "officer" && platformRole && PLATFORM_ROLE_LABEL[platformRole]
    ? PLATFORM_ROLE_LABEL[platformRole]
    : role ? ROLE_LABEL[role] : "No role selected";

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();

    function onPointerDown(event: PointerEvent) {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    }

    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function closeAndRestore() {
    setOpen(false);
    buttonRef.current?.focus();
  }

  /** Demo accounts only: switch to the seeded demo user of another role (a real sign-in, via
   *  POST /api/auth/demo-login). A real account never gets this menu. */
  function chooseRole(next: Role) {
    setOpen(false);
    demoLogin(personaFor(next)).then(
      () => navigate(roleHome(next)),
      () => navigate("/staff?demo=1"),
    );
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeAndRestore();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;

    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    if (items.length === 0) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLElement);
    let index = current;
    if (event.key === "Home") index = 0;
    else if (event.key === "End") index = items.length - 1;
    else if (event.key === "ArrowDown") index = (current + 1 + items.length) % items.length;
    else index = (current - 1 + items.length) % items.length;
    items[index]?.focus();
  }

  return (
    <div
      className="cs-menu-wrap"
      ref={wrapRef}
      onBlur={(event) => {
        if (!wrapRef.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        id={buttonId}
        className="cs-user-btn"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="cs-avatar" aria-hidden="true">
          {initials(displayName)}
        </span>
        <span className="cs-user-btn__meta">
          <span className="cs-user-btn__name">{displayName}</span>
          <span className="cs-user-btn__role">{roleLabel}</span>
        </span>
        <ChevronDown aria-hidden="true" focusable="false" size={16} />
      </button>

      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          className="cs-menu"
          role="menu"
          aria-labelledby={buttonId}
          onKeyDown={onMenuKeyDown}
        >
          <div className="cs-menu__header">
            <p className="cs-menu__name">{displayName}</p>
            <p className="cs-menu__email">
              {session
                ? `${roleLabel} · ${session.demo ? "demo account" : (session.employeeId ?? session.mobile ?? "signed in")}`
                : "Not signed in"}
            </p>
          </div>

          <div role="group" aria-label="Demo">
            <p className="cs-menu__label">Demo</p>
            {/* "Try demo" roles: signed out or on a demo account; a real account never switches. */}
            {(!session || session.demo ? (Object.keys(ROLE_META) as Role[]) : []).map((demoRole) => {
              const { Icon, label, blurb } = ROLE_META[demoRole];
              const checked = session?.role === demoRole;
              return (
                <button
                  key={demoRole}
                  className="cs-menu__item"
                  type="button"
                  role="menuitemradio"
                  aria-checked={checked}
                  onClick={() => chooseRole(demoRole)}
                >
                  <Icon aria-hidden="true" focusable="false" size={18} />
                  <span className="cs-menu__item-text">
                    <span>{label}</span>
                    <span className="cs-menu__item-desc">{blurb}</span>
                  </span>
                  {checked ? <Check aria-hidden="true" focusable="false" size={16} /> : null}
                </button>
              );
            })}

            <hr className="cs-menu__divider" />

            <button
              className="cs-menu__item"
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                demo.start();
              }}
            >
              <PlayCircle aria-hidden="true" focusable="false" size={18} />
              <span className="cs-menu__item-text">
                <span>Run the 90-second demo</span>
                <span className="cs-menu__item-desc">A guided tour with captions · N for notes</span>
              </span>
            </button>
            <button
              className="cs-menu__item"
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                setQr(true);
              }}
            >
              <QrCode aria-hidden="true" focusable="false" size={18} />
              <span className="cs-menu__item-text">
                <span>Open on your phone</span>
                <span className="cs-menu__item-desc">QR code for the demo</span>
              </span>
            </button>

            <button
              className="cs-menu__item"
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                navigate("/design");
              }}
            >
              <LayoutDashboard aria-hidden="true" focusable="false" size={18} />
              <span className="cs-menu__item-text">
                <span>Design system</span>
                <span className="cs-menu__item-desc">Open /design</span>
              </span>
            </button>
          </div>

          {session ? (
            <>
              <hr className="cs-menu__divider" />
              <button
                className="cs-menu__item"
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  void logout().then(() => navigate(session.role === "applicant" ? "/login" : "/staff"));
                }}
              >
                <LogOut aria-hidden="true" focusable="false" size={18} />
                <span>Sign out</span>
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      <Dialog open={qr} onClose={() => setQr(false)} title="Open the demo on your phone">
        {qr ? (
          <Suspense fallback={null}>
            <QrCard />
          </Suspense>
        ) : null}
      </Dialog>
    </div>
  );
}
