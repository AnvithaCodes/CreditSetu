import {
  Building2,
  ChartNoAxesCombined,
  ChartScatter,
  ClipboardList,
  Clock,
  GitFork,
  Globe2,
  Landmark,
  LayoutDashboard,
  MapPin,
  Scale,
  ScrollText,
  Table2,
  Wallet,
} from "lucide-react";
import type { Role } from "../auth";
import { NATIVE_BUILD } from "../lib/platform";
import type { NavGroup, NavItem } from "../navigation";
import { hubLabel, navSimplified } from "../navModel";

export const platformGroups: NavGroup[] = [
  {
    label: "Business & Lending",
    items: [
      { to: "/command-centre", label: "Command centre", Icon: LayoutDashboard, description: "Cash movement, balances and upcoming obligations." },
      { to: "/registry", label: "Enterprise registry", Icon: Building2, description: "Profiles, financial records, CSV import and private evidence." },
      { to: "/assessment", label: "Credit assessment", Icon: ClipboardList, description: "Score and save the model's seven measured inputs." },
      { to: "/workflow", label: "Credit workflow", Icon: GitFork, description: "8-stage DAG reviews, dependencies, peer review and disclosure screening." },
    ],
  },
  {
    label: "Analyse",
    items: [
      { to: "/cohorts", label: "Cohort intelligence", Icon: ChartNoAxesCombined, description: "Compare enterprise cohorts, Z-scores and review notes." },
      { to: "/planning", label: "Planning & stress", Icon: Clock, description: "Model loan amortisation, investment and cash flow stress." },
      { to: "/portfolio", label: "Loans & repayments", Icon: Wallet, description: "Loan accounts, repayment schedules and arrears tracking." },
      { to: "/observatory", label: "3D observatory", Icon: ChartScatter, description: "Explore the model's 3D energy/probability surface and feasible recourse." },
      { to: "/admin", label: "Data Explorer", Icon: Table2, description: "Inspect all unified platform tables, analytics and safe edits." },
    ],
  },
  {
    label: "Intelligence & Field",
    items: [
      { to: "/economy", label: "Economic newsroom", Icon: Globe2, description: "Official RBI notices, watchlists and World Bank indicators." },
      { to: "/map", label: "Verification map", Icon: MapPin, description: "Shopfront verification, regional workload and field visits." },
      { to: "/financing", label: "Mudra financing", Icon: Landmark, description: "Compare PMMY bands and manage enterprise shortlists." },
      { to: "/regulatory", label: "Regulatory chat", Icon: Scale, description: "Ask date-scoped questions across official RBI & DPDP clauses." },
    ],
  },
  {
    label: "Manage & Admin",
    items: [
      { to: "/governance", label: "Grievances & policies", Icon: ScrollText, description: "Manage enterprise access, policies, consents, grievances and activity." },
    ],
  },
];

export const platformRoutes = platformGroups.flatMap((group) => group.items);

const researchPaths = new Set([
  "/observatory",
  "/admin",
  "/economy",
  "/regulatory",
  "/research/model-lab",
  "/model-lab",
]);

const applicantPaths = new Set([
  "/command-centre",
  "/registry",
  "/registry/new",
  "/planning",
  "/portfolio",
  "/financing",
  "/economy",
  "/regulatory",
  "/map",
]);

// The XGBoost lab is open to officers in the simplified navigation (Model lab hub); the API
// already serves it to every signed-in role.
const officerResearchTabs = new Set(["/research/model-lab", "/research/published", "/fairness"]);

export function canOpenPlatform(path: string, role: Role, platformRole?: string) {
  if (path === "/admin") return role === "researcher" || (role === "officer" && platformRole === "admin");
  if (role === "researcher") return researchPaths.has(path);
  if (role === "applicant") return applicantPaths.has(path);
  return !["/registry/new", "/financing", "/enterprise-passport"].includes(path) && !officerResearchTabs.has(path);
}

const officerLabels: Record<string,string> = {"/assessment":"Officer workspace", "/planning":"Planning lab", "/portfolio":"Portfolio and repayments", "/map":"Financial access map"};

export function platformNav(role: Role, platformRole?: string): NavGroup[] {
  // The Android app ships without the Platform pages (applicant-only APK).
  if (NATIVE_BUILD) return [];
  const show = (path: string) => {
    if (role === "applicant") return ["/registry", "/portfolio", "/economy", "/regulatory"].includes(path);
    return (role !== "officer" || path !== "/governance") && canOpenPlatform(path, role, platformRole);
  };
  return platformGroups
    .map((group) => ({
      ...group,
      label: role === "officer" && group.label === "Intelligence & Field" ? "Explore" : group.label,
      items: group.items.filter((item) => show(item.to)).map(item => role === "officer" ? {...item, label: officerLabels[item.to] ?? item.label} : item),
    }))
    .filter((group) => group.items.length);
}

export function platformRoute(path: string): NavItem | undefined {
  return platformRoutes.find((item) => item.to === path);
}

/** Eyebrow for a Platform page: its hub in the simplified navigation, else its group. */
export function platformEyebrow(path: string): string | undefined {
  if (navSimplified()) {
    const hub = hubLabel(path);
    if (hub) return hub;
  }
  return platformGroups.find(group => group.items.some(item => item.to === path))?.label;
}
