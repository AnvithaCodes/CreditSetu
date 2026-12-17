import { useIsPresent } from "../motion";
import { useTranslation } from "react-i18next";
import { CardListen } from "../components/applicant/CardListen";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../auth";
import { roleHome } from "../navigation";
import { usePlatformAccess } from "./Access";
import { call, Editor, EnterpriseCombobox, Page, Panel, Status, useResource } from "./client";
import type { Enterprise } from "./client";
import { canOpenPlatform, platformRoute } from "./navigation";
import { navSimplified } from "../navModel";
import RoleStrip from "./RoleStrip";
import { RouteTabs } from "../components/ui";
import "./platform.css";

const Dashboard = lazy(() => import("./Finance").then(m => ({ default: m.Dashboard })));
const Registry = lazy(() => import("./Finance").then(m => ({ default: m.Registry })));
const Assessment = lazy(() => import("./OfficerWorkspace"));
const Planning = lazy(() => import("./Finance").then(m => ({ default: m.Planning })));
const Registration = lazy(() => import("./Finance").then(m => ({ default: function RegisterEnterprise({ onCreate }: { onCreate: (enterprise: Enterprise) => void }) {
  return <Page title="Register an enterprise" description="Create a profile for financial records and credit reviews.">
    <Panel title="Enterprise details"><Editor fields={m.enterpriseFields} button="Create enterprise" submit={async values =>
      onCreate(await call<Enterprise>("/enterprises", "POST", values))}/></Panel>
  </Page>;
} })));
const Cohorts = lazy(() => import("./Lifecycle").then(m => ({ default: m.Cohorts })));
const Portfolio = lazy(() => import("./Lifecycle").then(m => ({ default: m.Portfolio })));
const Governance = lazy(() => import("./Lifecycle").then(m => ({ default: m.Governance })));
const Workflow = lazy(() => import("./Workflow"));
const Observatory = lazy(() => import("./Observatory"));
const Geography = lazy(() => import("./Geography"));
const ModelLab = lazy(() => import("./ModelLab"));
const Admin = lazy(() => import("./Admin"));
const Newsroom = lazy(() => import("./Newsroom"));
const Regulatory = lazy(() => import("./RegulatoryChat"));
const Financing = lazy(() => import("./Intelligence").then(m => ({ default: m.Financing })));

export default function Workspace({officerAudit}: {officerAudit?: ReactNode}) {
  const { session, status } = useAuth();
  const identity = usePlatformAccess();
  const location = useLocation();
  const present = useIsPresent();
  if (!present) return null;
  if (status === "loading") return <Status busy />;
  if (!session) return <Navigate to="/login" replace />;
  if (session.role === "applicant" && location.pathname === "/regulatory") return <Navigate to="/copilot?mode=regulatory" replace state={{from:location.state?.returnTo}} />;
  if (location.pathname === "/admin" && identity?.busy) return <Status busy />;
  if (session.role === "officer" && location.pathname === "/governance") return <Navigate replace to="/officer/audit?tab=grievances" />;
  if (location.pathname !== "/officer/settings" && !officerAudit && !canOpenPlatform(location.pathname, session.role, identity?.data?.role)) {
    return <Navigate to={roleHome(session.role)} replace />;
  }
  return <WorkspaceContent key={session.id} path={location.pathname} officerAudit={officerAudit} />;
}

function WorkspaceContent({ path, officerAudit }: { path: string; officerAudit?: ReactNode }) {
  const { t } = useTranslation();
  const identity = usePlatformAccess();
  const user = identity?.data;
  const { session } = useAuth();
  const [params] = useSearchParams();
  const grievances = params.get("tab") === "grievances";
  const canSelect = Boolean(user && session?.role !== "researcher");
  const enterprises = useResource<Enterprise[]>(canSelect ? "/enterprises" : null);
  const storage = "creditsetu-enterprise:" + session?.id;
  const [selected, setSelected] = useState(() => {
    try { return Number(sessionStorage.getItem(storage) || 0); }
    catch { return 0; }
  });
  const navigate = useNavigate();
  const companies = enterprises.data ?? [];
  const enterprise = companies.find(item => item.id === selected) ?? companies[0];
  const owner = user?.role === "applicant";
  const inline = ["/assessment", "/planning", "/observatory", "/portfolio", "/governance", "/officer/settings", "/map", "/financing"].includes(path);
  const select = (id: number) => {
    setSelected(id);
    try { sessionStorage.setItem(storage, String(id)); }
    catch { /* Preferences can remain in memory. */ }
  };
  function withCompany(render: (item: Enterprise) => ReactNode) {
    if (identity?.busy || (enterprises.busy && !enterprises.data)) return <Status busy />;
    if (!user) return <Status error={identity?.error || "Your sign-in has no linked enterprise account."} />;
    if (enterprises.error) return <Status error={enterprises.error} />;
    if (!enterprise) {
      const route = platformRoute(path);
      return <Page title={route?.label ?? "Enterprise workspace"} description={route?.description ?? ""}>
        <Panel title="Choose an enterprise">
          {owner ? <Link className="plat-primary" to="/registry/new">Register an enterprise</Link>
            : <p>No enterprises are assigned to you yet. An applicant&apos;s enterprise appears here automatically once it submits a loan application. A supervisor or administrator can also authorise you for an enterprise under Governance → Settings.</p>}
        </Panel>
      </Page>;
    }
    return <div key={enterprise.id}>{render(enterprise)}</div>;
  }
  let content: ReactNode;
  switch (path) {
    case "/command-centre": content = withCompany(e => <Dashboard enterprise={e} enterprises={companies} onSelectEnterprise={select} />); break;
    case "/registry": content = withCompany(e => <><Registry enterprise={e} enterprises={companies} onSelectEnterprise={select} onChange={enterprises.reload} readOnly={session?.role === "officer"} />
      {owner && <Link to="/registry/new">Register another enterprise</Link>}</>); break;
    case "/registry/new": content = identity?.busy ? <Status busy /> : owner
      ? <Registration onCreate={item => { select(item.id); enterprises.reload(); navigate("/registry"); }} />
      : <Status error="Enterprise registration requires an applicant account." />; break;
    case "/assessment": content = withCompany(e => <Assessment enterprise={e} enterprises={companies} onSelectEnterprise={select} />); break;
    case "/workflow": content = withCompany(e => <Workflow enterprise={e.id} user={user!} enterprises={companies} onSelectEnterprise={select} />); break;
    case "/cohorts": content = <Cohorts enterprises={companies} />; break;
    case "/planning": content = withCompany(e => <Planning enterprise={e.id} />); break;
    case "/observatory": content = <Observatory enterprise={enterprise?.id} enterprises={companies} onSelectEnterprise={select} />; break;
    case "/portfolio": content = withCompany(e => <Portfolio enterprise={e.id} readOnly={owner} />); break;
    case "/economy": content = <Newsroom user={user} />; break;
    case "/map": content = <Geography enterprise={enterprise} enterprises={companies} onSelectEnterprise={select} user={user} />; break;
    case "/financing": content = <Financing enterprise={enterprise?.id} />; break;
    case "/regulatory": content = <Regulatory />; break;
    case "/officer/settings": content = user?.role === "admin" ? withCompany(e => <Governance enterprise={e.id} user={user} section="staff" />) : null; break;
    case "/officer/audit": content = <>{!navSimplified() && <RouteTabs label="Governance sections" tabs={[
      { to: "/officer/audit", label: "Audit" }, { to: "/officer/audit?tab=grievances", label: "Grievances & policies" }]} />}{grievances ? <>{enterprise && <EnterpriseCombobox enterprises={companies} value={enterprise.id} onChange={select} />}{withCompany(e => <Governance enterprise={e.id} user={user!} section="grievances" />)}</> : officerAudit}</>; break;
    case "/governance": content = withCompany(e => <Governance enterprise={e.id} user={user!} />); break;
    case "/admin": content = <Admin />; break;
    case "/research/model-lab": case "/model-lab": content = <ModelLab />; break;
  }
  const spoken = ({"/registry":"registry", "/registry/new":"registry", "/portfolio":"portfolio", "/economy":"news"} as Record<string,string>)[path];
  // Applicants: Financing is one page with two tabs (loans and repayments, Mudra schemes).
  const financingTabs = owner && (path === "/portfolio" || path === "/financing")
    ? <RouteTabs label={t("platformNav.financing")} tabs={[
        { to: "/portfolio", label: t("platformNav.portfolio") },
        { to: "/financing", label: t("platformNav.mudra") },
      ]} />
    : null;
  const staff = Boolean(user && ["officer","supervisor","compliance","admin"].includes(user.role));
  return <div className="plat-shell">
    {staff && user && <RoleStrip user={user} />}
    {financingTabs}
    {owner && spoken && <CardListen id={"platform-"+spoken} text={t("platformNav."+spoken)} />}
    {inline && enterprise && <div className="plat-tools plat-context">
      <EnterpriseCombobox enterprises={companies} value={enterprise.id} onChange={select} />
    </div>}
    <Suspense fallback={<Status busy />}>{content}</Suspense>
  </div>;
}
