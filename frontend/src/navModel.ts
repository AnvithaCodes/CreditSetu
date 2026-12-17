import {
  BookUser,
  BrainCircuit,
  Briefcase,
  ChartNoAxesCombined,
  FileText,
  FlaskConical,
  HelpCircle,
  Home,
  Landmark,
  LayoutDashboard,
  ListChecks,
  Scale,
  ScrollText,
  ShieldCheck,
  Table2,
  BadgeCheck,
  ClipboardList,
  TrendingUp,
  type LucideIcon,
} from "lucide-react";
import type { Role } from "./auth";
import type { RouteTab } from "./components/ui/RouteTabs";

/**
 * Simplified navigation (feature flag `nav`, on by default): at most seven top-level entries
 * per role, each either a page or a hub whose sections are route tabs. Every tab is an
 * existing route, so old links and bookmarks still open the same page (now inside its hub);
 * the hub URLs and the retired routes redirect (see `NAV_REDIRECTS`).
 *
 * Opt out (the previous navigation): `?nav=classic` once (remembered), or VITE_NAV=classic at
 * build time. `?nav=simple` switches back.
 */
export const MAX_TOP_LEVEL = 7;

const NAV_KEY = "creditsetu-nav";

export function navSimplified(): boolean {
  if (import.meta.env.VITE_NAV === "classic") return false;
  try {
    const choice = new URLSearchParams(window.location.search).get("nav");
    if (choice === "classic" || choice === "simple") localStorage.setItem(NAV_KEY, choice);
    return localStorage.getItem(NAV_KEY) !== "classic";
  } catch {
    return true;
  }
}

export interface NavTab extends RouteTab {
  /** Only shown to Platform admins (the Data Explorer, staff settings). */
  adminOnly?: boolean;
}

export interface NavEntry {
  id: string;
  label: string;
  Icon: LucideIcon;
  /** Where the entry goes: its own page, or the hub's first tab. */
  to: string;
  /** A hub's sections (route tabs). Empty for a plain page. */
  tabs: NavTab[];
  /** Extra paths that belong to this entry (detail pages, sub-routes). */
  also?: string[];
  /** A hub only signed-in accounts get (applicant "My business"); its pages are tabs. */
  menu?: boolean;
  /** Read-only pages are marked in the sidebar (the researcher's audit trail). */
  readOnly?: boolean;
}

const tab = (to: string, label: string, extra: Partial<NavTab> = {}): NavTab => ({ to, label, ...extra });

const page = (id: string, label: string, Icon: LucideIcon, to: string, also: string[] = []): NavEntry => ({
  id,
  label,
  Icon,
  to,
  tabs: [],
  also,
});

const hub = (id: string, label: string, Icon: LucideIcon, tabs: NavTab[], also: string[] = []): NavEntry => ({
  id,
  label,
  Icon,
  to: tabs[0].to,
  tabs,
  also,
});

/** The hubs, by id. Officer, supervisor, compliance and admin accounts share the officer set. */
const HUBS = {
  lending: hub("lending", "Lending", Briefcase, [
    tab("/command-centre", "Command centre"),
    tab("/registry", "Registry"),
    tab("/workflow", "Workflow"),
    tab("/assessment", "Assessment"),
  ]),
  analyse: hub("analyse", "Analyse", ChartNoAxesCombined, [
    tab("/cohorts", "Cohorts"),
    tab("/planning", "Planning"),
    tab("/portfolio", "Portfolio"),
    tab("/officer/compare", "Compare"),
    tab("/map", "Field map"),
  ]),
  modelLab: hub("model-lab", "Model lab", FlaskConical, [
    tab("/observatory", "Observatory"),
    tab("/model-lab", "XGBoost lab"),
  ]),
  governance: hub("governance", "Governance", ScrollText, [
    tab("/officer/audit", "Audit"),
    tab("/officer/memo", "Memo"),
    tab("/officer/audit?tab=grievances", "Policies"),
    tab("/officer/settings", "Settings"),
    tab("/admin", "Data Explorer", { adminOnly: true }),
  ]),
  regulatory: hub("regulatory", "Regulatory and news", Scale, [
    tab("/regulatory", "Regulatory"),
    tab("/economy", "Intelligence"),
  ]),
  business: {
    ...hub("business", "My business", Landmark, [
      tab("/registry", "Registry"),
      // The owner submits and follows loan applications here; staff review them under Lending.
      tab("/workflow", "Applications"),
      // One Financing page: loans and repayments, and the Mudra schemes, as its two tabs.
      tab("/portfolio", "Financing", { also: ["/financing"] }),
      // Grievances about a decision or data use, and consent to the lending policies.
      tab("/governance", "Requests"),
      tab("/economy", "Economic newsroom"),
    ], ["/registry/new"]),
    menu: true,
  } as NavEntry,
} as const;

const ROLE_ENTRIES: Record<Role, NavEntry[]> = {
  applicant: [
    page("home", "Home", Home, "/home", ["/tracking"]),
    page("result", "My result", FileText, "/result"),
    page("improve", "Improve", TrendingUp, "/improve"),
    page("passport", "Credit Passport", BookUser, "/passport"),
    page("consent", "Consent", ShieldCheck, "/consent"),
    page("help", "Help", HelpCircle, "/help"),
    HUBS.business,
  ],
  officer: [
    page("overview", "Overview", LayoutDashboard, "/officer/overview"),
    page("queue", "Queue", ListChecks, "/officer/queue"),
    HUBS.lending,
    HUBS.analyse,
    HUBS.modelLab,
    HUBS.governance,
    HUBS.regulatory,
  ],
  researcher: [
    page("model", "Model", BrainCircuit, "/research/model"),
    HUBS.modelLab,
    page("fairness", "Fairness", Scale, "/research/fairness"),
    page("claims", "Claims", BadgeCheck, "/research/claims"),
    { ...page("audit", "Audit", ClipboardList, "/research/audit"), readOnly: true },
    page("data", "Data Explorer", Table2, "/admin"),
    HUBS.regulatory,
  ],
};

/** The entries a role sees. Admin-only tabs are dropped for everyone but Platform admins. */
export function navEntries(role: Role, platformRole?: string): NavEntry[] {
  const admin = platformRole === "admin";
  return ROLE_ENTRIES[role].map((entry) => {
    const tabs = entry.tabs.filter((item) => !item.adminOnly || admin);
    return { ...entry, tabs, to: tabs[0]?.to ?? entry.to };
  });
}

function pathOf(to: string): string {
  return to.split("?")[0];
}

/** The entry the current page belongs to (for the active state, the hub tabs, the eyebrow). */
export function activeEntry(entries: NavEntry[], pathname: string): NavEntry | undefined {
  return entries.find(
    (entry) =>
      pathOf(entry.to) === pathname ||
      entry.tabs.some((item) => pathOf(item.to) === pathname || (item.also ?? []).includes(pathname)) ||
      (entry.also ?? []).includes(pathname),
  );
}

/** Hub label for a path, whatever the role (Platform page eyebrows). */
export function hubLabel(pathname: string, only?: Role): string | undefined {
  // With a role, only that role's hubs count: /economy is "My business" for an applicant but
  // "Regulatory and news" for staff.
  for (const role of (only ? [only] : Object.keys(ROLE_ENTRIES)) as Role[]) {
    const entry = activeEntry(ROLE_ENTRIES[role], pathname);
    if (entry && entry.tabs.length) return entry.label;
  }
  return undefined;
}

/** Hub entry URLs and retired routes: where they go now. */
export const NAV_REDIRECTS: Record<string, string> = {
  "/lending": "/command-centre",
  "/analyse": "/cohorts",
  "/news": "/economy",
  "/research/model-lab": "/model-lab",
  "/my-business": "/registry",
  // Retired duplicates of the researcher pages (they rendered the same model card and
  // fairness audit inside the Platform shell).
  "/research/published": "/research/model",
  "/fairness": "/research/fairness",
};

export const _forTests = { ROLE_ENTRIES, HUBS };
