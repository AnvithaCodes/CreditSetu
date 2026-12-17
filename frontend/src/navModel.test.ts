import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { activeEntry, hubLabel, MAX_TOP_LEVEL, NAV_REDIRECTS, navEntries } from "./navModel";
import { isRouteTabActive } from "./components/ui/RouteTabs";
import { askModes } from "./components/chrome/AskSetu";
import type { Role } from "./auth";

const ACCOUNTS: Array<[Role, string | undefined]> = [
  ["applicant", undefined],
  ["officer", undefined],
  ["officer", "officer"],
  ["officer", "supervisor"],
  ["officer", "compliance"],
  ["officer", "admin"],
  ["researcher", undefined],
];

// The routes are shared by the web app (App.tsx) and the Android app (AppNative.tsx) in appRoutes.tsx.
const app = ["App.tsx", "appRoutes.tsx"].map((file) => readFileSync(resolve(__dirname, file), "utf8")).join("\n");
const platformRoutes = readFileSync(resolve(__dirname, "platform/navigation.ts"), "utf8");
const classicNav = readFileSync(resolve(__dirname, "navigation.ts"), "utf8");
/** Every path the router knows: literal routes, Platform routes and classic nav items. */
const known = new Set(
  [...app.matchAll(/path="([^"]+)"/g), ...app.matchAll(/\["(\/[^"]+)",/g), ...platformRoutes.matchAll(/to: "([^"]+)"/g), ...classicNav.matchAll(/to: "([^"]+)"/g)]
    .map((m) => m[1]),
);

describe("simplified navigation", () => {
  it.each(ACCOUNTS)("%s (%s): at most seven top-level entries, no duplicate labels or targets", (role, platformRole) => {
    const entries = navEntries(role, platformRole);
    expect(entries.length).toBeLessThanOrEqual(MAX_TOP_LEVEL);
    const labels = entries.map((e) => e.label);
    const targets = entries.map((e) => e.to);
    expect(new Set(labels).size).toBe(labels.length);
    expect(new Set(targets).size).toBe(targets.length);
  });

  it.each(ACCOUNTS)("%s (%s): every page belongs to exactly one entry", (role, platformRole) => {
    const entries = navEntries(role, platformRole);
    const pages = entries.flatMap((e) => (e.tabs.length ? e.tabs.map((t) => t.to) : [e.to]));
    expect(new Set(pages).size).toBe(pages.length);
    for (const page of pages) expect(known.has(page.split("?")[0]), page).toBe(true);
  });

  it("the applicant has its six pages plus one hub (registry, applications, loans and repayments, requests, newsroom)", () => {
    const entries = navEntries("applicant");
    expect(entries.filter((e) => !e.menu).map((e) => e.to)).toEqual(["/home", "/result", "/improve", "/passport", "/consent", "/help"]);
    const menu = entries.find((e) => e.menu);
    expect(menu?.tabs.map((t) => t.to)).toEqual(["/registry", "/workflow", "/portfolio", "/governance", "/economy"]);
  });

  it("staff entries follow the brief: Overview, Queue, Lending, Analyse, Model lab, Governance, Regulatory and news", () => {
    expect(navEntries("officer").map((e) => e.label)).toEqual([
      "Overview", "Queue", "Lending", "Analyse", "Model lab", "Governance", "Regulatory and news",
    ]);
    const tabs = (id: string) => navEntries("officer").find((e) => e.id === id)!.tabs.map((t) => t.to);
    expect(tabs("lending")).toEqual(expect.arrayContaining(["/command-centre", "/registry", "/workflow"]));
    expect(tabs("analyse")).toEqual(expect.arrayContaining(["/cohorts", "/planning", "/portfolio"]));
    expect(tabs("model-lab")).toEqual(["/observatory", "/model-lab"]);
    expect(tabs("governance")).toEqual(expect.arrayContaining(["/officer/audit", "/officer/memo", "/officer/audit?tab=grievances"]));
    expect(tabs("regulatory")).toEqual(["/regulatory", "/economy"]);
  });

  it("admin-only tabs appear only for Platform admins", () => {
    const governance = (platformRole?: string) => navEntries("officer", platformRole).find((e) => e.id === "governance")!.tabs;
    expect(governance("admin").some((t) => t.to === "/admin")).toBe(true);
    expect(governance("supervisor").some((t) => t.to === "/admin")).toBe(false);
  });

  it("finds the hub of a tab page, and its label for the page eyebrow", () => {
    expect(activeEntry(navEntries("officer"), "/workflow")?.id).toBe("lending");
    expect(activeEntry(navEntries("officer"), "/officer/queue")?.id).toBe("queue");
    expect(hubLabel("/cohorts")).toBe("Analyse");
    expect(hubLabel("/officer/queue")).toBeUndefined();
  });

  it("every redirect lands on a page that is in the navigation", () => {
    const pages = new Set(
      ACCOUNTS.flatMap(([role, pr]) => navEntries(role, pr).flatMap((e) => [e.to, ...e.tabs.map((t) => t.to)])).map((p) => p.split("?")[0]),
    );
    for (const [from, to] of Object.entries(NAV_REDIRECTS)) {
      expect(pages.has(to), `${from} -> ${to}`).toBe(true);
      expect(app).toContain("NAV_REDIRECTS");
    }
  });
});

describe("route tabs", () => {
  it("matches the path, and a query tab only when its query matches", () => {
    const audit = { to: "/officer/audit", label: "Audit" };
    const policies = { to: "/officer/audit?tab=grievances", label: "Policies" };
    expect(isRouteTabActive(audit, "/officer/audit", "")).toBe(true);
    expect(isRouteTabActive(policies, "/officer/audit", "")).toBe(false);
    expect(isRouteTabActive(policies, "/officer/audit", "?tab=grievances")).toBe(true);
    expect(isRouteTabActive(audit, "/officer/audit", "?tab=grievances")).toBe(false);
    expect(isRouteTabActive(audit, "/officer/memo", "")).toBe(false);
  });
});

describe("Ask Setu", () => {
  it("applicants get My result and Rules; staff get Rules", () => {
    expect(askModes("applicant")).toEqual(["result", "rules"]);
    expect(askModes("officer")).toEqual(["rules"]);
    expect(askModes("researcher")).toEqual(["rules"]);
  });
});
