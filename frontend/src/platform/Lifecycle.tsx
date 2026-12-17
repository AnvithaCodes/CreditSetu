import { useSearchParams } from "react-router-dom";
import { useEffect, useMemo, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { call, Editor, money, Page, Panel, Records, Status, today, useResource, GridTable } from "./client";
import { Button, Checkbox, Input, Select, Tabs } from "../components/ui";
import type { Enterprise, Row, User } from "./client";
import { useThemePalette } from "./themePalette";

const field = (name:string,label:string,optional=false)=>({name,label,optional});
const date = (name:string,label:string)=>({name,label,type:"date" as const,initial:today()});
const num = (name:string,label:string,initial?:number)=>({name,label,type:"number" as const,min:0,initial});
const choice = (name:string,label:string,rows:Row[])=>({name,label,options:rows.map(r=>({value:r.id,label:String(r.name||r.display_name||"#"+r.id)}))});

type CohortMetric = "cash_flow" | "income" | "expense" | "cash_balance";
const METRIC_LABEL: Record<CohortMetric, string> = {
  cash_flow: "Net cash flow",
  income: "Total income",
  expense: "Total expense",
  cash_balance: "Cash balance",
};

function computeCohortStats(members: Row[], metric: CohortMetric) {
  const vals = members.map(m => Number(m[metric] ?? 0)).filter(Number.isFinite);
  const n = vals.length;
  if (!n) return null;
  const sorted = [...vals].sort((a, b) => a - b);
  const mean = vals.reduce((s, v) => s + v, 0) / n;
  const median = n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / n;
  const std = Math.sqrt(variance);

  // Mode via rounded ₹5k band when values vary continuously
  const bucketCounts = new Map<number, number>();
  for (const v of vals) {
    const b = Math.round(v / 5000) * 5000;
    bucketCounts.set(b, (bucketCounts.get(b) || 0) + 1);
  }
  const [modeVal, modeFreq] = [...bucketCounts.entries()].sort((a, b) => b[1] - a[1])[0];

  const rows = members.map((m, i) => {
    const val = Number(m[metric] ?? 0);
    const inc = Number(m.income ?? 0);
    const exp = Number(m.expense ?? 0);
    const margin = inc > 0 ? ((inc - exp) / inc) * 100 : 0;
    const z = std > 1e-6 ? (val - mean) / std : 0;
    const status = z >= 1.0 ? "Outperformer (Z ≥ +1)" : z <= -1.0 ? "Watchlist (Z ≤ -1)" : "Normal band";
    return {
      id: m.id || i,
      name: String(m.name || "#" + (m.id || i)),
      shortName: String(m.name || "#" + (m.id || i)).slice(0, 14),
      value: val,
      margin: Number(margin.toFixed(1)),
      z: Number(z.toFixed(2)),
      status,
    };
  });

  return { n, mean, median, modeVal, modeFreq, std, variance, min: sorted[0], max: sorted[n - 1], rows };
}

export function Cohorts({enterprises}:{enterprises:Enterprise[]}) {
  const pal = useThemePalette();
  const list=useResource<Row[]>("/cohorts");
  const shared=useResource<Row[]>("/cohort-reviews/shared");
  const [selected,S]=useState<number>(),[fixed,F]=useState(false),[members,M]=useState<number[]>([]);
  const [metric, setMetric] = useState<CohortMetric>("cash_flow");
  const group=useResource<{count:number;members:Row[];totals?:unknown;summary?:unknown}>(selected?"/cohorts/"+selected:null);
  const notes=useResource<Row[]>(selected?"/cohort-reviews?cohort_id="+selected:null);
  const [member,setMember]=useState<number>();
  const reviewers=useResource<Row[]>("/cohort-reviews/reviewers");
  const [shared_note,setShared]=useState("");
  const stats = useMemo(() => group.data?.members?.length ? computeCohortStats(group.data.members, metric) : null, [group.data, metric]);
  // Open the first saved cohort so the statistics are visible without an extra click.
  useEffect(() => {
    if (selected === undefined && list.data?.length) S(Number(list.data[0].id));
  }, [list.data, selected]);
  return <Page title="Cohort intelligence" description="Compare enterprises you can access. Use a fixed member list or a filter that updates when the registry changes.">
    <div className="plat-split"><Panel title="Define a cohort">
      <Select label="Cohort type" value={fixed?"fixed":"dynamic"} onChange={e=>F(e.target.value==="fixed")}
        options={[{value:"dynamic",label:"Dynamic filter"},{value:"fixed",label:"Fixed membership"}]}/>
      {fixed&&<fieldset className="plat-checklist"><legend>Members</legend>{enterprises.map(e=><Checkbox key={e.id} label={e.name} checked={members.includes(e.id)}
        onChange={event=>M(event.target.checked?[...members,e.id]:members.filter(id=>id!==e.id))}/>)}</fieldset>}
      <Editor key={String(fixed)} fields={[field("name","Cohort name"),...(!fixed?[field("sector","Sector",true),field("district","District",true)]:[])]}
        button="Save cohort" submit={async v=>{const r=await call<Row>("/cohorts","POST",{...v,...(fixed?{enterprise_ids:members}:{})});S(r.id);list.reload();}}/>
    </Panel><Panel title="Saved cohort definitions"><Status error={list.error} busy={list.busy}/>
      <Records rows={[...(list.data||[]),...(shared.data||[])].sort((a,b)=>{
        const fa=String(a.name).includes("Full 15-Enterprise")?0:1;
        const fb=String(b.name).includes("Full 15-Enterprise")?0:1;
        return fa-fb || Number(a.id)-Number(b.id);
      })} columns={["name","sector","district","shared"]} onSelect={r=>S(r.id)}/></Panel></div>
    <Status error={group.error} busy={group.busy}/>{group.data&&<Panel title={group.data.count+" matching enterprises"}>
      <Records rows={group.data.members.map((r,i)=>{
        // Ledger sums arrive as floats; show them to the paisa, not 564097.0799999998.
        const tidy:Row={...r,id:r.id||i};
        for(const k of ["income","expense","cash_flow","cash_balance"]) if(typeof r[k]==="number") tidy[k]=Math.round((r[k] as number)*100)/100;
        return tidy;})} columns={["name","sector","district","income","expense","cash_flow","cash_balance"]}/>
      <p className="plat-muted">Amounts describe recorded ledger activity within the visible member set.</p>

      {stats && (
        <>
          <div className="plat-tools" style={{ marginTop: 14, justifyContent: "space-between", alignItems: "center" }}>
            <h3 style={{ margin: 0 }}>Statistical inference &amp; peer benchmarking ({METRIC_LABEL[metric]}, n = {stats.n})</h3>
            <Select label="Analyse metric" value={metric} onChange={e => setMetric(e.target.value as CohortMetric)}
              options={(Object.keys(METRIC_LABEL) as CohortMetric[]).map(k => ({ value: k, label: METRIC_LABEL[k] }))} />
          </div>
          {stats.n < 5 && (
            <p className="plat-muted plat-warn">Small-cohort warning (n = {stats.n}): dispersion estimates are illustrative only.</p>
          )}
          <div className="plat-kpis" style={{ marginTop: 10 }}>
            <div><small>Mean (μ)</small><strong>{money(stats.mean)}</strong><span>Average across cohort</span></div>
            <div><small>Median</small><strong>{money(stats.median)}</strong><span>50th percentile</span></div>
            <div><small>Mode (~₹5k band)</small><strong>{money(stats.modeVal)}</strong><span>{stats.modeFreq} of {stats.n} members</span></div>
            <div><small>Std dev (σ)</small><strong>{money(stats.std)}</strong><span>Dispersion</span></div>
            <div><small>Variance (σ²)</small><strong>{Math.round(stats.variance).toLocaleString("en-IN")}</strong><span>Squared spread</span></div>
            <div><small>Range (min → max)</small><strong>{money(stats.max - stats.min)}</strong><span>{money(stats.min)} – {money(stats.max)}</span></div>
          </div>

          <div className="plat-split" style={{ marginTop: 14 }}>
            <div>
              <h4>Z-score peer deviation (Z = (x − μ) / σ)</h4>
              <div className="plat-chart"><ResponsiveContainer><BarChart data={stats.rows} onClick={event=>{
                const row=event?.activePayload?.[0]?.payload as Row|undefined;if(row)setMember(row.id);
              }}><CartesianGrid vertical={false}/><XAxis dataKey="shortName" tick={{ fontSize: 10 }}/><YAxis domain={[-2.5, 2.5]}/><Tooltip formatter={(v: number) => `Z = ${v.toFixed(2)}`} />
                <ReferenceLine y={0} stroke={pal.borderStrong} />
                <ReferenceLine y={1} stroke={pal.chart.success} strokeDasharray="3 3" />
                <ReferenceLine y={-1} stroke={pal.chart.saffron} strokeDasharray="3 3" />
                <Bar dataKey="z" name="Z-score" isAnimationActive={false}>
                  {stats.rows.map(r => (
                    <Cell key={r.id} fill={r.z >= 1 ? pal.chart.success : r.z <= -1 ? pal.chart.saffron : pal.chart.cyan} />
                  ))}
                </Bar>
              </BarChart></ResponsiveContainer></div>
            </div>
            <div>
              <h4>Operating margin % ((Income − Expense) / Income)</h4>
              <div className="plat-chart"><ResponsiveContainer><BarChart data={stats.rows} onClick={event=>{
                const row=event?.activePayload?.[0]?.payload as Row|undefined;if(row)setMember(row.id);
              }}><CartesianGrid vertical={false}/><XAxis dataKey="shortName" tick={{ fontSize: 10 }}/><YAxis unit="%"/><Tooltip formatter={(v: number) => `${v}%`} />
                <ReferenceLine y={0} stroke={pal.borderStrong} />
                <Bar dataKey="margin" name="Operating margin %" fill={pal.chart.indigo} isAnimationActive={false} radius={[4,4,0,0]} />
              </BarChart></ResponsiveContainer></div>
            </div>
          </div>

          <GridTable caption="Cohort Z-score inferences" headers={["Enterprise", METRIC_LABEL[metric], "Z-score", "Operating margin", "Inference"]} numeric={[1,2,3]} literal={[0]}
            rows={stats.rows.map(r => ({ key: r.id, cells: [
              <strong key="n">{r.name}</strong>, money(r.value), <strong key="z">{r.z >= 0 ? "+" : ""}{r.z.toFixed(2)}</strong>,
              `${r.margin}%`, <span key="s" className="plat-pill">{r.status}</span>,
            ] }))} />
        </>
      )}

      {!!group.data.members.length&&<div style={{ marginTop: 14 }}><h4>Income vs Expense</h4><div className="plat-chart"><ResponsiveContainer><BarChart data={group.data.members} onClick={event=>{
        const row=event?.activePayload?.[0]?.payload as Row|undefined;if(row)setMember(row.id);
      }}><CartesianGrid vertical={false}/><XAxis dataKey="name"/><YAxis/><Tooltip formatter={value=>money(value)}/>
        <Bar dataKey="income" fill={pal.chart.success} isAnimationActive={false}/><Bar dataKey="expense" fill={pal.chart.saffron} isAnimationActive={false}/>
      </BarChart></ResponsiveContainer></div></div>}
      {member&&<p>Chart selection: {String(group.data.members.find(row=>row.id===member)?.name||"record")}</p>}
    </Panel>}
    {selected&&group.data&&<div className="plat-split"><Panel title="Review agenda and follow-ups">
      {group.data.members.length>0&&<Editor key={selected+":"+member} fields={[
        {...choice("enterprise_id","Cohort member",group.data.members),initial:member},
        {name:"kind",label:"Entry type",initial:"agenda",options:["agenda","finding","follow_up"].map(value=>({value,label:value.split("_").join(" ")}))},
        field("note","Review note")]} button="Post review note" submit={async v=>{await call("/cohort-reviews/"+selected,"POST",v);notes.reload();}}/>}
      <Status error={notes.error}/><Records rows={notes.data||[]} columns={["enterprise","author","kind","note","created_at"]}/>
    </Panel>{list.data?.some(r=>r.id===selected)&&<Panel title="Share cohort review">
      <p>Choose a colleague to review this cohort with you. They see only the enterprises already assigned to them.</p>
      {(reviewers.data||[]).length
        ? <Editor fields={[{name:"reviewer_id",label:"Colleague",options:(reviewers.data||[]).map(r=>({value:r.id as number,label:String(r.display_name)+" ("+String(r.role)+")"}))}]} button="Grant review access"
            submit={async v=>{await call("/cohort-reviews/"+selected+"/grant","POST",{reviewer_id:Number(v.reviewer_id)});setShared("Review access granted.");}}/>
        : <p className="plat-empty">No other active staff accounts.</p>}
      {shared_note&&<p role="status">{shared_note}</p>}
    </Panel>}</div>}
  </Page>;
}

type Portfolio = {principal_recorded:number;outstanding_principal:number;repayments_recorded:number;overdue_scheduled_amount:number;accounts:Row[]};
export function Portfolio({enterprise, readOnly=false}:{enterprise:number; readOnly?:boolean}) {
  const pal = useThemePalette();
  const base="/enterprises/"+enterprise;
  const loans=useResource<Row[]>(base+"/loans"), repayments=useResource<Row[]>(base+"/repayments");
  const [asOf,D]=useState(today());
  const portfolio=useResource<Portfolio>(base+"/portfolio?as_of="+asOf);
  const refresh=()=>{loans.reload();repayments.reload();portfolio.reload();};
  const repaymentRecords=<Records rows={repayments.data||[]} columns={["loan_id","paid_on","amount","reference"]}/>;
  return <Page title="Loans and repayments" description="Track the repayment schedule of each debt or registered loan: what is due, what was paid, and what is still owed.">
    <Panel title="Servicing position"><div className="plat-fields"><Input label="As of" type="date" value={asOf} onChange={e=>D(e.target.value||today())}/></div>
      <Status error={portfolio.error} busy={portfolio.busy}/>
      {portfolio.data&&<><ul className="plat-statlist"><li>Principal recorded <b>{money(portfolio.data.principal_recorded)}</b></li>
        <li>Repayments recorded <b>{money(portfolio.data.repayments_recorded)}</b></li><li>Scheduled arrears <b>{money(portfolio.data.overdue_scheduled_amount)}</b></li>
        <li>Outstanding principal <b>{money(portfolio.data.outstanding_principal)}</b></li></ul>
        {!!portfolio.data.accounts.length&&<div className="plat-chart"><ResponsiveContainer><BarChart data={portfolio.data.accounts}>
          <CartesianGrid vertical={false}/><XAxis dataKey="name"/><YAxis/><Tooltip formatter={v=>money(v)}/>
          <Bar dataKey="paid" fill={pal.chart.success}/><Bar dataKey="overdue" fill={pal.chart.saffron}/>
        </BarChart></ResponsiveContainer></div>}
        <Records rows={portfolio.data.accounts} columns={["name","principal","outstanding_principal","paid","scheduled_remaining","overdue","source_debt_id"]}/>
        {!portfolio.data.accounts.length&&<p className="plat-muted">{readOnly?"No debt with a monthly payment has been added yet. Add one under My business → Registry → Debts and its repayment schedule appears here.":"No loan accounts yet."}</p>}</>}
    </Panel>
    {readOnly ? <div className="plat-split"><Panel title="Record a repayment on one of your debts">
        <p className="plat-muted">Each debt you add under Registry → Debts gets a repayment schedule here. Record what you pay your lender and the outstanding balance, arrears and the command centre update straight away.</p>
        {(portfolio.data?.accounts||[]).some(a=>a.source_debt_id)
          ? <Editor fields={[choice("loan_id","Debt",(portfolio.data?.accounts||[]).filter(a=>a.source_debt_id)),num("amount","Paid amount (₹)"),
            date("paid_on","Paid on"),field("reference","Receipt or UPI reference")]} submit={async v=>{await call(base+"/repayments","POST",v);refresh();}}/>
          : <p className="plat-empty">No debt with a repayment schedule yet.</p>}</Panel>
        <Panel title="Recorded repayments">{repaymentRecords}</Panel></div>
      : <div className="plat-split"><Panel title="Register a loan account"><Editor fields={[field("name","Loan reference"),num("principal","Principal (₹)"),
          num("annual_rate","Annual rate (%)"),{...num("months","Term (months)"),step:1,min:1},date("first_due","First due date")]}
          submit={async v=>{await call(base+"/loans","POST",v);refresh();}}/></Panel>
          <Panel title="Record a repayment"><Editor fields={[choice("loan_id","Loan account",loans.data||[]),num("amount","Paid amount (₹)"),
            date("paid_on","Paid on"),field("reference","Receipt reference")]} submit={async v=>{await call(base+"/repayments","POST",v);refresh();}}/>
            {repaymentRecords}</Panel></div>}
  </Page>;
}

function PassportFlashcard({ title, payload, fingerprint, expires }: {
  title: string;
  payload: Record<string, unknown>;
  fingerprint?: string;
  expires?: number | null;
}) {
  const prob = typeof payload.probability === "number" ? `${(payload.probability * 100).toFixed(1)}%` : "—";
  const decision = String(payload.decision || "PENDING");
  return (
    <div className="plat-passport-card">
      <div className="plat-passport-head">
        <div>
          <span className="plat-passport-kicker">{title}</span>
          <h3>{String(payload.enterprise || "Enterprise")}</h3>
          <small>{String(payload.district || "—")} · {String(payload.sector || "—")} {payload.udyam ? `· ${String(payload.udyam)}` : ""}</small>
        </div>
        <div className="plat-passport-badge">
          <strong>{decision}</strong>
          <span>P(repay) {prob}</span>
        </div>
      </div>
      <div className="plat-passport-grid">
        <div><small>Cash balance</small><strong>{money(payload.cash_balance)}</strong></div>
        <div><small>Total income</small><strong>{money(payload.income)}</strong></div>
        <div><small>Net cash flow</small><strong>{money(payload.cash_flow)}</strong></div>
        <div><small>Debt outstanding</small><strong>{money(payload.debt_outstanding)}</strong></div>
      </div>
      <div className="plat-passport-foot">
        {fingerprint && <code>SHA-256: {fingerprint}</code>}
        {expires && <small>Expires: {new Date(expires * 1000).toLocaleString("en-IN")}</small>}
      </div>
    </div>
  );
}

export function PassportVerifier() {
  const [result, setResult] = useState<{payload:Record<string,unknown>;fingerprint:string;share_expires?:number}>();
  return <Panel title="Verify passport snapshot">
    <Editor fields={[field("token","Share token (43 chars)")]} button="Verify snapshot" submit={async values => {
      setResult(undefined);
      const token = String(values.token).trim();
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("Enter a valid 43-character share token.");
      setResult(await call("/platform-passport/"+encodeURIComponent(token), "GET", undefined, "/api/public"));
    }} />
    {result && <PassportFlashcard title="Verified shared snapshot" payload={result.payload} fingerprint={result.fingerprint} expires={result.share_expires} />}
  </Panel>;
}

export function SharedPassport({token}:{token:string}) {
  const data=useResource<unknown>("/platform-passport/"+encodeURIComponent(token), "/api/public");
  return <Page title="Shared Credit Passport" description="Point-in-time snapshot from an expiring sharing link.">
    <Panel><Status error={data.error} busy={data.busy}/>{data.data!==undefined&&<pre>{JSON.stringify(data.data,null,2)}</pre>}</Panel></Page>;
}

const REVIEW_TARGET_DAYS=14;
const statusText:Record<string,string>={open:"Open",under_review:"Under review",resolved:"Resolved"};

/** One request in full. Opening a row moves focus here, so the click is never silent. */
function GrievanceDetail({row,canReview,onClose,review}:{row:Row;canReview:boolean;onClose:()=>void;review:(v:Record<string,unknown>)=>Promise<void>}) {
  const ref=useRef<HTMLElement>(null);
  useEffect(()=>{ref.current?.scrollIntoView?.({block:"nearest",behavior:"smooth"});ref.current?.focus();},[]);
  const raised=Number(row.created_at)?new Date(Number(row.created_at)*1000):null;
  const status=String(row.status||"open");
  const days=raised?Math.floor((Date.now()-raised.getTime())/86400000):null;
  const overdue=status!=="resolved"&&days!==null&&days>REVIEW_TARGET_DAYS;
  return <section className="plat-panel plat-grievance" ref={ref} tabIndex={-1} aria-label={"Request: "+String(row.subject)}>
    <h2>{String(row.subject)}</h2>
    <dl className="plat-facts">
      <dt>Status</dt><dd>{statusText[status]??status}{overdue?" · past the "+REVIEW_TARGET_DAYS+"-day internal review target":""}</dd>
      <dt>Raised</dt><dd>{raised?raised.toLocaleString():"Date unavailable"}{days!==null&&status!=="resolved"?` (${days} day${days===1?"":"s"} ago)`:""}</dd>
      <dt>Record version</dt><dd>{String(row.version)}</dd>
    </dl>
    <h3>What was reported</h3>
    <p>{String(row.detail||"")}</p>
    <h3>Response</h3>
    <p>{String(row.resolution||"")||"No response has been written yet."}</p>
    {canReview&&status!=="resolved"&&<Editor fields={[
      {name:"status",label:"New status",options:[{value:"under_review",label:"Under review"},{value:"resolved",label:"Resolved"}],initial:status==="open"?"under_review":status},
      field("resolution","Response (at least 10 characters)")]} button="Save response" reset={false} submit={review}/>}
    {canReview&&status==="resolved"&&<p className="plat-muted">This request is resolved and can no longer be edited.</p>}
    {!canReview&&status!=="resolved"&&<p className="plat-muted">A compliance officer, supervisor or administrator will respond here.</p>}
    <div className="plat-form__actions"><Button variant="secondary" onClick={onClose}>Close</Button></div>
  </section>;
}

export function Governance({enterprise,user,section}:{enterprise:number;user:User;section?:"audit"|"grievances"|"staff"}) {
  const base="/enterprises/"+enterprise;
  const groups=useResource<Row[]>(base+"/members"), staff=useResource<Row[]>(user.role==="admin"?"/auth/staff":null);
  const audit=useResource<Row[]>(base+"/audit"), requests=useResource<Row[]>(base+"/grievances"), policies=useResource<Row[]>("/policies");
  const consent=useResource<Row[]>(base+"/consents");
  const [selectedRequest,P]=useState<Row>();
  const [statusFilter,setStatusFilter]=useState("all");
  const [params,setParams]=useSearchParams();
  const linkedRequest=section === "grievances" ? params.get("request") : null;
  const picked=selectedRequest ?? requests.data?.find(row=>String(row.id)===linkedRequest);
  const isApplicant=user.role==="applicant";
  const isReviewer=["admin","compliance","supervisor"].includes(user.role);
  const isPublisher=["admin","compliance"].includes(user.role);
  const shownRequests=(requests.data||[]).filter(row=>statusFilter==="all"||row.status===statusFilter);
  const policyName=(id:unknown)=>{const p=(policies.data||[]).find(row=>row.id===id);return p?`${p.name} v${p.version}`:"Policy #"+String(id);};
  const consentRows=(consent.data||[]).map(row=>({...row,policy:policyName(row.policy_id)}));
  const [localTab, setTab] = useState<"Grievances & Policies" | "Staff & Access" | "Audit timeline">("Grievances & Policies");
  const tab = section === "audit" ? "Audit timeline" : section === "grievances" ? "Grievances & Policies" : section === "staff" ? "Staff & Access" : localTab;
  const tabs: Array<"Grievances & Policies" | "Staff & Access" | "Audit timeline"> = user.role === "admin"
    ? ["Grievances & Policies", "Staff & Access", "Audit timeline"]
    : ["Grievances & Policies", "Audit timeline"];

  return <Page title={section === "staff" ? "Staff & access" : section === "grievances" ? "Grievances & policies" : "Governance and audit"} description={section === "staff" ? "Manage staff accounts and enterprise access." : "Review requests, policy versions and consent history."}>
    {(() => {
      const body = <>

    {tab === "Grievances & Policies" && (
      <>
      <p className="plat-muted plat-purpose" id="grievance-purpose">{isApplicant
        ? "Use this page to raise a complaint about a decision, your data or the service, to follow the answer, and to record your consent to the lending policies. Every step is written to the audit timeline."
        : isReviewer
          ? "Review the requests raised by this enterprise's owner, write a response of at least 10 characters and resolve it. Compliance and administrators publish policy versions. Every step is written to the audit timeline."
          : "Read-only view for officers: you can see requests, responses and policies for your assigned enterprises. Compliance, supervisors and administrators respond to requests."}</p>
      <div className="plat-split"><Panel title={isApplicant ? "My requests for review" : "Requests for review"}>
        {isApplicant && <Editor fields={[field("subject","Subject"),field("detail","Describe the issue")]} button="Submit grievance"
          submit={async v=>{await call(base+"/grievances","POST",v);requests.reload();audit.reload();}}/>}
        <Select label="Show" value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}
          options={[{value:"all",label:"All requests"},{value:"open",label:"Open (not yet picked up)"},{value:"under_review",label:"Under review"},{value:"resolved",label:"Resolved"}]}/>
        <Status error={requests.error} busy={requests.busy}/>
        {!requests.busy&&!(requests.data||[]).length
          ? <p className="plat-empty">{isApplicant?"You have not raised a request for this enterprise.":"No requests have been raised for this enterprise."}</p>
          : <Records rows={shownRequests} columns={["subject","status","created_at"]} onSelect={row=>{P(row);}}/>}
      </Panel>
      {picked&&<GrievanceDetail key={String(picked.id)+":"+String(picked.version)} row={picked} canReview={isReviewer}
        onClose={()=>{P(undefined);if(linkedRequest)setParams({tab:"grievances"});}}
        review={async v=>{await call(base+"/grievances/"+picked.id+"/review","PUT",{...v,version:picked.version});P(undefined);requests.reload();audit.reload();}}/>}
      <Panel title="Policies and consent">
        <p className="plat-muted">Policies are published with a version and an effective date. Consent is recorded against the version in force, so the history shows what each person agreed to.</p>
        <Records rows={policies.data||[]} columns={["name","version","effective_on"]}/>
        {isApplicant&&<Editor fields={[choice("policy_id","Effective policy",policies.data||[]),{name:"granted",label:"Grant consent",type:"checkbox"}]}
          button="Record consent choice" submit={async v=>{await call(base+"/consents","POST",v);consent.reload();}}/>}
        <h3>Consent history</h3>
        <Records rows={consentRows} columns={["policy","granted","created_at"]}/>
        {isPublisher&&<Editor fields={[field("name","Policy name"),field("version","Version"),field("description","Policy description"),date("effective_on","Effective date")]}
          button="Publish policy version" submit={async v=>{await call("/policies","POST",v);policies.reload();audit.reload();}}/>}
      </Panel></div>
      </>
    )}

    {tab === "Staff & Access" && user.role === "admin" && (
      <div className="plat-split"><Panel title="Create staff account"><Editor fields={[field("display_name","Full name"),
        field("employee_id","Employee ID"),{name:"email",label:"Email",type:"email"},{name:"password",label:"Password (at least 12 characters)",type:"password"},
        {name:"role",label:"Role",options:["officer","supervisor","compliance"].map(value=>({value,label:value}))}]}
        submit={async v=>{await call("/auth/staff","POST",v);staff.reload();}}/></Panel><Panel title="Authorise enterprise access">
        <Editor fields={[choice("user_id","Staff member",staff.data||[])]} button="Grant access"
          submit={async v=>{await call(base+"/members","POST",v);groups.reload();audit.reload();}}/>
        <Records rows={groups.data||[]} columns={["display_name","role"]}/></Panel></div>
    )}

    {tab === "Audit timeline" && (
      <Panel title="Audit timeline"><Status error={audit.error} busy={audit.busy}/>
        {section === "audit" && <p className="plat-muted">Open a grievance event to view its request and current status.</p>}
        <Records rows={audit.data||[]} columns={["created_at","actor_id","action","object_type","object_id"]}
          onSelect={section === "audit" ? row => {
            if (String(row.object_type).toLowerCase().includes("grievance")) setParams({tab:"grievances",request:String(row.object_id)});
          } : undefined}/></Panel>
    )}
      </>;
      return section ? body : <Tabs label="Governance sections" value={tab} onChange={id => setTab(id as typeof localTab)}
        items={tabs.map(t => ({ id: t, label: t, content: t === tab ? body : null }))}/>;
    })()}
  </Page>;
}
