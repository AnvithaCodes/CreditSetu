import {
  BadgeCheck,
  BrainCircuit,
  ClipboardList,
  FileText,
  GitCompareArrows,
  HelpCircle,
  Home,
  LayoutDashboard,
  ListChecks,
  NotebookPen,
  Scale,
  ScrollText,
  Settings,
  ShieldCheck,
  TrendingUp,
  type LucideIcon,
} from "lucide-react";
import type { Role } from "./auth";

export const ROLE_LABEL: Record<Role, string> = {
  applicant: "Applicant",
  officer: "Officer",
  researcher: "Researcher",
};

export const ROLE_META: Record<Role, { label: string; Icon: LucideIcon; blurb: string }> = {
  applicant: {
    label: ROLE_LABEL.applicant,
    Icon: Home,
    blurb: "Own application, reasons and recourse",
  },
  officer: {
    label: ROLE_LABEL.officer,
    Icon: ShieldCheck,
    blurb: "Decision queue and audit trail",
  },
  researcher: {
    label: ROLE_LABEL.researcher,
    Icon: BrainCircuit,
    blurb: "Model card, fairness and claims",
  },
};

export interface NavItem {
  to: string;
  label: string;
  Icon: LucideIcon;
  /** Sentence shown on the route's placeholder page. */
  description: string;
  /** Read-only routes are marked in the sidebar and on the page. */
  readOnly?: boolean;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

/** Every role only ever receives its own group set; nothing is disabled. */
export const ROLE_NAV: Record<Role, NavGroup[]> = {
  applicant: [
    {
      label: "Application",
      items: [
        {
          to: "/home",
          label: "Home",
          Icon: Home,
          description: "Your application status and the next thing to do.",
        },
        {
          to: "/result",
          label: "My result",
          Icon: FileText,
          description: "The decision, the reasons behind it and the range we are confident in.",
        },
        {
          to: "/improve",
          label: "Improve",
          Icon: TrendingUp,
          description: "Actions that may improve your score before the next review.",
        },
        {
          to: "/consent",
          label: "Consent",
          Icon: ShieldCheck,
          description: "Who can see your data, for what purpose, and how to withdraw consent.",
        },
        {
          to: "/help",
          label: "Help",
          Icon: HelpCircle,
          description: "Ask for a human review, or get help understanding this decision.",
        },
      ],
    },
  ],
  officer: [
    {
      label: "Workspace",
      items: [
        {
          to: "/officer/overview",
          label: "Overview",
          Icon: LayoutDashboard,
          description: "Today's volume, ageing applications and decisions that need attention.",
        },
        {
          to: "/officer/queue",
          label: "Queue",
          Icon: ListChecks,
          description: "Work applications in order, with reasons and policy checks beside each one.",
        },
        {
          to: "/officer/compare",
          label: "Compare",
          Icon: GitCompareArrows,
          description: "Compare similar applications without using protected attributes.",
        },
      ],
    },
    {
      label: "Governance",
      items: [
        {
          to: "/officer/audit",
          label: "Audit & governance",
          Icon: ScrollText,
          description: "Every override, its author, its reason and the model version in force.",
        },
        {
          to: "/officer/memo",
          label: "Memo",
          Icon: NotebookPen,
          description: "Draft the decision memo that travels with the application.",
        },
        {
          to: "/officer/settings",
          label: "Settings",
          Icon: Settings,
          description: "Live decision thresholds, the served model and console preferences.",
        },
      ],
    },
  ],
  researcher: [
    {
      label: "Model",
      items: [
        {
          to: "/research/model",
          label: "Model",
          Icon: BrainCircuit,
          description: "Model card, experiments A–E, real-data checks, claims and known limits.",
        },
        {
          to: "/research/model-lab",
          label: "XGBoost Model Lab",
          Icon: BrainCircuit,
          description: "Inspect decision trees, raw margin accumulation and calibration.",
        },
        {
          to: "/research/fairness",
          label: "Fairness",
          Icon: Scale,
          description: "Group-level approval rates, calibration and disparity thresholds.",
        },
      ],
    },
    {
      label: "Oversight",
      items: [
        {
          to: "/research/claims",
          label: "Claims",
          Icon: BadgeCheck,
          description: "Claims made about the model, and the evidence that supports each one.",
        },
        {
          to: "/research/audit",
          label: "Audit",
          Icon: ClipboardList,
          description: "Read-only decision trail for research and regulatory review.",
          readOnly: true,
        },
      ],
    },
  ],
};

export const ROLE_HOME: Record<Role, string> = {
  applicant: "/home",
  officer: "/officer/overview",
  researcher: "/research/model",
};

export function roleHome(role: Role | null | undefined): string {
  return role ? ROLE_HOME[role] : "/login";
}

export function flatNav(role: Role): NavItem[] {
  return ROLE_NAV[role].flatMap((group) => group.items);
}

export function findNavItem(path: string): { role: Role; item: NavItem } | null {
  for (const role of Object.keys(ROLE_NAV) as Role[]) {
    for (const group of ROLE_NAV[role]) {
      const item = group.items.find((entry) => entry.to === path);
      if (item) return { role, item };
    }
  }
  return null;
}
