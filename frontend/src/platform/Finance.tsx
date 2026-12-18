import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { ScoreResponse } from "./researchApi";
import { call, Editor, EnterpriseCombobox, exportRows, GridTable, money, Page, Panel, percent, pretty, Records, Status, today, useResource } from "./client";
import { Button, Checkbox, Input, Tabs } from "../components/ui";
import type { Enterprise, Field, Row } from "./client";
import EvidenceFiles from "./EvidenceFiles";
import ImportCentre from "./ImportCentre";
import { useThemePalette } from "./themePalette";

const select = (name:string, label:string, items:string[], initial?:string):Field =>
  ({name,label,initial,options:items.map(value=>({value,label:value.split("_").join(" ")}))});
const number = (name:string,label:string,initial?:number):Field => ({name,label,type:"number",min:0,initial});
const dateField = (name:string,label:string):Field => ({name,label,type:"date",initial:today()});
const txt = (name:string,label:string, optional=false):Field => ({name,label,optional});
const options = (rows:Row[], label:string) => rows.map(r=>({value:r.id,label:String(r[label] || "#" + r.id)}));

export const enterpriseFields:Field[] = [txt("name","Enterprise name"),select("category","Business size",["micro","small","medium","other"],"micro"),
  select("sector","Industry",["Retail","Services","Manufacturing","Food","Agriculture","Other"],"Retail"),
  select("structure","Structure",["Proprietorship","Partnership","Company","Other"],"Proprietorship"),
  dateField("established","Established"),{...number("employee_count","Employees",0),step:1},
  txt("state","State"),txt("district","District"),txt("pin","Six-digit PIN"),txt("address","Address",true),
  select("operating_model","Operating model",["physical","online","hybrid"],"physical"), {name:"seasonal",label:"Seasonal activity",type:"checkbox"}];

/** ₹ axis labels in Indian units: 1.2L, 3.4Cr. */
const compactRupees = (value: number) => {
  const v = Math.abs(value), sign = value < 0 ? "−" : "";
  if (v >= 1e7) return sign + "₹" + (v / 1e7).toFixed(1) + "Cr";
  if (v >= 1e5) return sign + "₹" + (v / 1e5).toFixed(1) + "L";
  if (v >= 1e3) return sign + "₹" + Math.round(v / 1e3) + "k";
  return sign + "₹" + Math.round(v);
};
type SimResult = {monthly_payment:number;total_interest:number;stressed_cash_after_payment:number;base_cash_after_payment:number;
  base_dscr?:number|null;stressed_dscr?:number|null;schedule:{month:number;balance:number}[];
  payback_months?:number|null;expansion_cash_after_payment?:number|null};

/** The decision rule for a stress scenario, in one sentence. */
export function reading(base:number, stressed:number) {
  if (base >= 0 && stressed >= 0) return "Reading: the business covers the instalment in a normal month and in the stressed month.";
  if (base >= 0) return "Reading: the instalment is covered only if nothing goes wrong. Under the stress the business is short each month; consider a smaller amount, a longer term or a cash reserve first.";
  return "Reading: even a normal month does not cover this instalment. The loan is not affordable on these figures.";
}
type PeerNet = { id: number; name: string; net: number; balance: number };

type Overview = {income:number;expense:number;cash_flow:number;cash_balance:number;invoices_due:number;payables_due:number;debt_outstanding:number;debt_recorded?:number;
  monthly:{month:string;income:number;expense:number;net:number}[]};
export function Dashboard({enterprise, enterprises = [], onSelectEnterprise}:{enterprise:Enterprise; enterprises?:Enterprise[]; onSelectEnterprise?:(id:number)=>void}) {
  const pal = useThemePalette();
  const [entSearch, setEntSearch] = useState("");
  const [entPage, setEntPage] = useState(0);
  const base = "/enterprises/"+enterprise.id;
  const overview = useResource<Overview>(base+"/overview");
  const scores = useResource<Row[]>(base+"/assessments");
  const latest = scores.data?.[0]?.result as ScoreResponse | undefined;
  const d = overview.data;
  const kpis = d ? [["Cash balance",money(d.cash_balance),"registry"],["Net operating cash",money(d.cash_flow),"registry"],
    ["Outstanding invoices",money(d.invoices_due),"registry"],["Latest model estimate",latest?percent(latest.probability):"—","assessment"]] : [];
  // Net operating cash for every enterprise in the workspace, so the officer can see who is
  // generating cash and who is burning it, and jump straight to any of them.
  const [peers, setPeers] = useState<PeerNet[]>();
  const peerKey = enterprises.slice(0, 24).map(e => e.id).join(",");
  useEffect(() => {
    if (enterprises.length < 2) return;
    let live = true;
    Promise.all(enterprises.slice(0, 24).map(e => call<Overview>(`/enterprises/${e.id}/overview`)
      .then(o => ({ id: e.id, name: e.name, net: o.cash_flow, balance: o.cash_balance }))
      .catch(() => null)))
      .then(rows => { if (live) setPeers(rows.filter((r): r is PeerNet => r !== null).sort((a, b) => b.net - a.net)); });
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peerKey]);
  const burning = peers?.filter(p => p.net < 0).length ?? 0;
  const entFiltered = enterprises.filter(e => {
    const q = entSearch.trim().toLowerCase();
    return !q || [e.id, e.name, e.sector, e.district, e.state].some(v => String(v ?? "").toLowerCase().includes(q));
  });
  const entPages = Math.max(1, Math.ceil(entFiltered.length / 10));
  const entCur = Math.min(entPage, entPages - 1);
  const entSlice = entFiltered.slice(entCur * 10, (entCur + 1) * 10);
  return <Page title="Financial command centre" description={enterprise.name+" · "+enterprise.district+", "+enterprise.state}>
    <section className="plat-hero" aria-labelledby="plat-hero-title">
      <div className="plat-hero__copy">
        <p className="cs-eyebrow">Financial intelligence</p>
        <h2 id="plat-hero-title">See the full picture of your business.</h2>
        <p>Track cash, run simulations and follow the evidence behind each credit review.</p>
        <Link className="cs-btn cs-btn--primary" to="/registry">Open your registry</Link>
      </div>
      <div className="plat-hero__mark" aria-hidden="true"><span>₹</span></div>
    </section>
    <Status error={overview.error} busy={overview.busy}/>
    <div className="plat-kpis">{kpis.map(([label,value,path])=><Link to={"/"+path} key={label}><small>{label}</small><strong>{value}</strong><span>View detail ↗</span></Link>)}</div>
    <div className="plat-split"><Panel title="Monthly cash movement">
      {d?.monthly.length ? <div className="plat-chart"><ResponsiveContainer><ComposedChart data={d.monthly}>
        <CartesianGrid vertical={false} stroke={pal.border}/><XAxis dataKey="month" tick={{ fontSize: 11 }}/><YAxis tickFormatter={compactRupees} width={64}/>
        <Tooltip formatter={value=>money(value)}/><ReferenceLine y={0} stroke={pal.border}/>
        <Legend/><Bar dataKey="income" name="Income" isAnimationActive={false} fill={pal.chart.indigo} radius={[5,5,0,0]}/><Bar dataKey="expense" name="Expense" isAnimationActive={false} fill={pal.chart.saffron} radius={[5,5,0,0]}/>
        <Line dataKey="net" name="Net" type="monotone" isAnimationActive={false} stroke={pal.chart.success} strokeWidth={2.5} dot={{ r: 3 }}/>
      </ComposedChart></ResponsiveContainer></div> : <p className="plat-empty">Add income and expenses to populate the cash-flow chart.</p>}
    </Panel><Panel title="Upcoming obligations">
      {d && <dl className="plat-facts"><dt>Supplier payables</dt><dd>{money(d.payables_due)}</dd><dt>Debt outstanding (after repayments)</dt><dd>{money(d.debt_outstanding)}</dd><dt>Debt principal as recorded</dt><dd>{money(d.debt_recorded ?? d.debt_outstanding)}</dd>
      <dt>Invoice balance</dt><dd>{money(d.invoices_due)}</dd></dl>}
      <div className="plat-links"><Link to="/planning">Run a stress scenario ↗</Link><Link to="/workflow">Check credit review progress ↗</Link><Link to="/portfolio">Track repayment obligations ↗</Link></div>
    </Panel></div>
    {enterprises.length > 1 && (
      <div className="plat-split" style={{ marginTop: 16 }}>
        <Panel title={`All enterprises in workspace (${entFiltered.length})`}>
          <Input label="Search enterprises" type="search" placeholder="Name, sector, district or ID" value={entSearch}
            onChange={e=>{setEntSearch(e.target.value);setEntPage(0);}} />
          <GridTable caption="Workspace enterprises" headers={["ID","Enterprise","Sector","District","State","Action"]} numeric={[0]} literal={[1]}
            rows={entSlice.map(e => ({ key: e.id, highlight: e.id === enterprise.id, cells: [
              e.id, <strong key="n">{e.name}</strong>, e.sector, e.district, e.state,
              onSelectEnterprise ? <Button key="a" size="sm" variant={e.id === enterprise.id ? "primary" : "secondary"} onClick={() => onSelectEnterprise(e.id)}>
                {e.id === enterprise.id ? "Active" : "Inspect"}</Button> : null,
            ] }))} />
          <div className="plat-tools plat-paging">
            <small>{entFiltered.length} enterprises · page {entCur + 1} of {entPages}</small>
            {entPages > 1 && <>
              <Button size="sm" variant="secondary" disabled={entCur === 0} onClick={() => setEntPage(entCur - 1)}>← Previous</Button>
              <Button size="sm" variant="secondary" disabled={entCur + 1 >= entPages} onClick={() => setEntPage(entCur + 1)}>Next →</Button>
            </>}
          </div>
        </Panel>
        <Panel title="Net operating cash by enterprise">
          {!peers ? <p className="plat-empty">Comparing enterprises…</p> : <>
            <p className="plat-muted">
              {peers.length - burning} of {peers.length} enterprises generate cash over the recorded period
              {burning ? <>; <strong>{burning}</strong> {burning === 1 ? "is" : "are"} spending more than {burning === 1 ? "it earns" : "they earn"}</> : null}.
              {onSelectEnterprise ? " Click a bar to open that enterprise." : ""}
            </p>
            <div className="plat-chart" style={{ height: Math.max(220, peers.length * 38 + 40) }}><ResponsiveContainer>
              <BarChart data={peers} layout="vertical" margin={{ left: 8, right: 16 }}>
                <CartesianGrid horizontal={false} stroke={pal.border}/>
                <XAxis type="number" tickFormatter={compactRupees}/>
                <YAxis type="category" dataKey="name" width={130} tick={{ fontSize: 11 }}/>
                <Tooltip formatter={value=>money(value)}/>
                <ReferenceLine x={0} stroke={pal.borderStrong}/>
                <Bar dataKey="net" name="Net operating cash" isAnimationActive={false} radius={[0,5,5,0]}
                  cursor={onSelectEnterprise ? "pointer" : undefined}
                  onClick={(row: { id?: number }) => row?.id && onSelectEnterprise?.(row.id)}>
                  {peers.map(p => <Cell key={p.id} fill={p.net < 0 ? pal.chart.saffron : p.id === enterprise.id ? pal.chart.indigo : pal.chart.success}
                    fillOpacity={p.id === enterprise.id ? 1 : 0.8}/>)}
                </Bar>
              </BarChart></ResponsiveContainer></div>
            <small className="plat-muted">Indigo is the enterprise you are viewing; saffron marks negative net cash.</small>
          </>}
        </Panel>
      </div>
    )}
  </Page>;
}

export function Registry({enterprise, enterprises = [], onSelectEnterprise, onChange, readOnly=false}:{enterprise:Enterprise; enterprises?:Enterprise[]; onSelectEnterprise?:(id:number)=>void; onChange:()=>void;readOnly?:boolean}) {
  const [collection,setCollection] = useState("profile");
  const [record,setRecord] = useState<Row>();
  const [creatingEnterprise, setCreatingEnterprise] = useState(false);
  const base = "/enterprises/"+enterprise.id;
  const accounts = useResource<Row[]>(base+"/accounts");
  const records = useResource<Row[]>(["profile","files"].includes(collection) ? null : base+"/"+collection);
  const [notice,setNotice] = useState("");
  const [error,setError] = useState("");
  const accountOptions = options(accounts.data || [],"name");
  const moneyField = (name:string,label:string) => ({...number(name,label),step:0.01});
  const obligation = [txt("reference","Reference"),txt("counterparty","Counterparty"),dateField("issued_on","Issued on"),
    dateField("due_on","Due on"),moneyField("amount","Total (₹)"),{...moneyField("paid_amount","Paid (₹)"),initial:0},txt("description","Notes",true)];
  const fields:Record<string,Field[]> = {
    accounts:[txt("name","Account name"),txt("institution","Institution",true),select("category","Account type",["cash","bank","wallet","other"],"cash"),
      select("purpose","Purpose",["business","personal"],"business"),moneyField("opening_balance","Opening balance (₹)"),dateField("opening_date","Opening date"),
      {name:"active",label:"Active account",type:"checkbox",initial:true}],
    transactions:[dateField("posted_on","Transaction date"),{name:"account_id",label:"Account",options:accountOptions},
      select("kind","Direction",["income","expense","transfer"],"income"),{name:"destination_account_id",label:"Transfer destination",options:accountOptions,optional:true},
      txt("category","Category"),moneyField("amount","Amount (₹)"),txt("counterparty","Counterparty",true),
      select("method","Payment method",["cash","upi","card","bank_transfer","other"],"cash"),txt("description","Notes",true),
      {name:"recurring",label:"Recurring",type:"checkbox"},{name:"reconciled",label:"Reconciled",type:"checkbox"}],
    invoices:obligation,payables:obligation,
    debts:[txt("name","Debt reference"),moneyField("principal","Principal (₹)"),number("annual_rate","Annual rate (%)"),moneyField("monthly_payment","Monthly payment (₹)"),dateField("opened_on","Opened")],
    assets:[txt("name","Asset"),txt("category","Category"),moneyField("value","Valuation (₹)"),dateField("valued_on","Valuation date"),{name:"liquid",label:"Liquid reserve",type:"checkbox"}],
  };
  const activeFields = (collection === "profile" ? enterpriseFields : fields[collection] || []).map(f=>{
    const value=(collection === "profile" ? (creatingEnterprise ? undefined : enterprise) : record)?.[f.name];
    return value===undefined||value===null ? f : {...f,initial:value as string|number|boolean};
  });
  return <Page title="Enterprise registry" description="Select or manage an enterprise profile to unlock its accounts, transactions, invoices, payables, debts, assets and files.">
    <div className="plat-tools" style={{ marginBottom: 12, flexWrap: "wrap", alignItems: "flex-end", gap: 12 }}>
      {enterprises.length > 0 && (
        <EnterpriseCombobox
          enterprises={enterprises}
          value={enterprise.id}
          onChange={id => { onSelectEnterprise?.(id); setRecord(undefined); setCreatingEnterprise(false); }}
        />
      )}
    </div>
    <Tabs label="Registry sections" value={collection} onChange={key=>{setCollection(key);setRecord(undefined);}}
      items={["profile",...Object.keys(fields),"files"].map(key=>({id:key,label:pretty(key),content:key===collection?<>
    {readOnly ? (collection==="files" ? <EvidenceFiles enterprise={enterprise.id} all readOnly/> : collection==="profile" ? <Panel title={enterprise.name}><Records rows={enterprises} columns={["name","applicant_name","sector","district","state","employee_count"]} onSelect={row=>onSelectEnterprise?.(row.id)}/></Panel> : <Panel title={`Saved ${collection} for ${enterprise.name}`}><Status error={records.error} busy={records.busy}/><Records rows={records.data||[]} columns={fields[collection].map(f=>f.name)}/></Panel>) : collection==="files" ? <EvidenceFiles enterprise={enterprise.id} all/> : <div className="plat-split"><Panel title={collection==="profile" ? (creatingEnterprise ? "Add new enterprise" : "Edit enterprise profile: " + enterprise.name) : (record ? "Edit record" : "Add "+collection+" record")}>
      {collection==="profile" && (
        <div className="plat-tools" style={{ marginBottom: 10 }}>
          <Button variant="secondary" onClick={()=>setCreatingEnterprise(!creatingEnterprise)}>
            {creatingEnterprise ? "← Back to edit selected" : "+ Add new enterprise"}
          </Button>
        </div>
      )}
      <Editor key={collection+":"+(creatingEnterprise?"new":enterprise.id)+":"+record?.id+":"+record?.version} fields={activeFields} reset={creatingEnterprise || (!record&&collection!=="profile")} button={collection==="profile" ? (creatingEnterprise ? "Create enterprise" : "Save profile changes") : "Save record"} submit={async values=>{
        if(collection==="profile"){
          if(creatingEnterprise){
            const created = await call<Enterprise>("/enterprises","POST",values);
            onChange();
            onSelectEnterprise?.(created.id);
            setCreatingEnterprise(false);
          } else {
            await call(base,"PUT",values);
            onChange();
          }
          return;
        }
        const dest=base+"/"+collection;
        setNotice("");
        let saved:Row|undefined;
        if(record){saved=await call<Row>(dest+"/"+record.id,"PUT",{...values,version:record.version});setRecord(undefined);}
        else saved=await call<Row>(dest,"POST",values);
        if(collection==="debts") setNotice(saved?.loan_id
          ? "Saved. A repayment schedule now exists for this debt: open Financing → Loans and repayments to record repayments. Your outstanding debt updates as you do."
          : "Saved. No repayment schedule was created: enter a monthly payment larger than the monthly interest to track repayments.");
        records.reload();if(collection==="accounts")accounts.reload();
      }} />
      <Status error={error}/>
      {notice&&collection==="debts"&&<p role="status" className="plat-status">{notice} <Link to="/portfolio">Open loans and repayments →</Link></p>}
      {record && (
        <div className="plat-tools" style={{ marginTop: 8 }}>
          <Button variant="secondary" onClick={()=>setRecord(undefined)}>Cancel edit</Button>
          <Button variant="danger" onClick={async ()=>{
            setError("");
            try {
              await call(base+"/"+collection+"/"+record.id, "DELETE");
              setRecord(undefined);
              records.reload();
              if(collection==="accounts")accounts.reload();
            } catch(e) { setError((e as Error).message); }
          }}>Delete record</Button>
        </div>
      )}
      {collection==="profile" && !creatingEnterprise && (
        <div className="plat-tools" style={{ marginTop: 8 }}>
          <Button variant="danger" onClick={async ()=>{
            setError("");
            // Enterprises are archived, never deleted: the audit trail, workflows and loans are
            // kept and the enterprise disappears from every list. The server's own reason is shown
            // if it refuses (e.g. not the owner).
            if (!window.confirm(`Archive ${enterprise.name}? It disappears from every list; its records and audit history are kept.`)) return;
            try {
              await call(base, "DELETE");
              onChange();
            } catch(e) { setError((e as Error).message); }
          }}>Archive enterprise</Button>
        </div>
      )}
    </Panel>{collection==="profile" ? (
      <Panel title={`All enterprises (${enterprises.length}) — click a row to unlock its subtabs`}>
        <Records rows={enterprises} columns={["name","sector","district","state","employee_count"]} name="registry-enterprises"
          onSelect={row=>{onSelectEnterprise?.(row.id);setCreatingEnterprise(false);}} />
      </Panel>
    ) : (
      <Panel title={`Saved ${collection} for ${enterprise.name}`}><Status error={records.error} busy={records.busy}/>
        <Records rows={records.data||[]} columns={[...fields[collection].slice(0,6).map(f=>f.name),...(collection==="debts"?["loan_id"]:[])]} name={"registry-"+collection} onSelect={setRecord}/>
      </Panel>
    )}</div>}
      </>:null}))}/>
    {collection==="debts"&&<ModelInputs enterprise={enterprise.id} key={records.data?.length}/>}
    {record&&["transactions","invoices","payables"].includes(collection)&&<EvidenceFiles enterprise={enterprise.id} relation={collection.slice(0,-1)} recordId={record.id}/>}
    {!readOnly && !["profile","files"].includes(collection) && <ImportCentre enterprise={enterprise.id} defaultKind={collection}
      onDone={()=>{records.reload();accounts.reload();onChange();}}/>}
  </Page>;
}

export function Planning({enterprise}:{enterprise:number}) {
  const pal = useThemePalette();
  const results=useResource<Row[]>("/enterprises/"+enterprise+"/simulations");
  const [active,S]=useState<Row>();
  const [params]=useSearchParams();
  const code=params.get("observation"),period=params.get("period");
  const observation=useResource<{title:string;value:number;source_url:string;retrieved:string;sha256:string}>(code==="FP.CPI.TOTL.ZG"&&period?"/newsroom/observations/"+code+"/"+encodeURIComponent(period):null);
  const [useObservation,setObservation]=useState(false);
  const answer=active?.result as SimResult | undefined;
  // Start new scenarios from what the business actually earns and spends, not placeholder numbers.
  const overview=useResource<Overview>("/enterprises/"+enterprise+"/overview");
  const months=overview.data?.monthly.length || 0;
  const avgIncome=months?Math.round(overview.data!.monthly.reduce((t,m)=>t+m.income,0)/months):25000;
  const avgExpense=months?Math.round(overview.data!.monthly.reduce((t,m)=>t+m.expense,0)/months):15000;
  // Show the newest saved scenario straight away; reset when the enterprise changes.
  useEffect(()=>{S(undefined);},[enterprise]);
  useEffect(()=>{if(!active&&results.data?.length)S(results.data[0]);},[results.data,active]);
  const compare=(results.data||[]).map(r=>{const x=r.result as SimResult|undefined;return x?{name:String(r.name),
    base:x.base_cash_after_payment,stressed:x.stressed_cash_after_payment,dscr:x.stressed_dscr ?? null}:null;})
    .filter((r):r is {name:string;base:number;stressed:number;dscr:number|null}=>r!==null).slice(0,8).reverse();
  const verdict=(dscr?:number|null)=>dscr==null?null:dscr>=1.5?["Comfortable","plat-pill--ok"]:dscr>=1.1?["Tight","plat-pill--warn"]:["Cannot service","plat-pill--bad"];
  return <Page title="Financial planning lab" description="Save amortisation and stress scenarios. Compare cash remaining before and after a change in revenue or costs.">
    <div className="plat-split"><Panel title="New stress scenario">
    {observation.data&&<div className="plat-source"><b>{observation.data.title} · {period}</b><p>{observation.data.value.toFixed(2)}%. Annual national observation.</p>
      <a href={observation.data.source_url} target="_blank" rel="noreferrer">Open official observation ↗</a>
      <Checkbox label="Use this value as an illustrative expense shock" checked={useObservation} onChange={e=>setObservation(e.target.checked)}/>
    </div>}
    {months>0&&<p className="plat-muted">Income and expense start from the {months}-month average in this enterprise's registry ({money(avgIncome)} in, {money(avgExpense)} out). Change them to test a different case.</p>}
    <Editor key={String(useObservation)+":"+enterprise+":"+avgIncome} fields={[txt("name","Scenario name"),number("amount","Loan amount (₹)",50000),
      number("annual_rate","Annual interest (%)",12),{...number("months","Months",24),step:1},number("monthly_income","Monthly income (₹)",avgIncome),
      number("monthly_expense","Monthly expense (₹)",avgExpense),{name:"revenue_shock",label:"Revenue change (−0.2 = −20%)",type:"number",min:-1,max:1,initial:-0.2},
      {name:"expense_shock",label:"Expense change (0.1 = +10%)",type:"number",min:-1,max:3,initial:useObservation&&observation.data?Number((observation.data.value/100).toFixed(6)):0.1},number("investment_cost","Investment cost (₹)",0),
      number("incremental_monthly_income","Extra monthly income (₹)",0),number("incremental_monthly_expense","Extra monthly expense (₹)",0)]}
      button="Calculate and save" submit={async v=>{S(await call("/enterprises/"+enterprise+"/simulations","POST",{...v,observation_period:useObservation?period:null}));results.reload();}}/></Panel>
      <Panel title="Saved scenarios"><Status error={results.error}/>
        {compare.length>0&&<><p className="plat-muted">Cash left each month after the loan instalment: normal month against the stressed month.</p>
        <div className="plat-chart" style={{height:Math.max(200,compare.length*46+60)}}><ResponsiveContainer><BarChart data={compare} layout="vertical" margin={{left:8,right:16}}>
          <CartesianGrid horizontal={false} stroke={pal.border}/><XAxis type="number" tickFormatter={compactRupees}/><YAxis type="category" dataKey="name" width={150} tick={{fontSize:11}}/>
          <Tooltip formatter={v=>money(v)}/><Legend/><ReferenceLine x={0} stroke={pal.borderStrong}/>
          <Bar dataKey="base" name="Normal month" fill={pal.chart.indigo} isAnimationActive={false} radius={[0,4,4,0]}/>
          <Bar dataKey="stressed" name="Stressed month" fill={pal.chart.success} isAnimationActive={false} radius={[0,4,4,0]}>
            {compare.map(r=><Cell key={r.name} fill={r.stressed<0?pal.chart.saffron:pal.chart.success}/>)}</Bar>
        </BarChart></ResponsiveContainer></div></>}
        <Records rows={results.data||[]} columns={["name","created_at"]} onSelect={S}/></Panel></div>
    {answer&&<Panel title={String(active?.name)}>
      <Button variant="secondary" onClick={()=>exportRows("creditsetu-amortisation",answer.schedule,["month","payment","principal","interest","balance"])}>Export payment schedule</Button>
      <p>{(active?.configuration as {observation_period?:string}|undefined)?.observation_period&&"Expense scenario referenced an official annual inflation observation."}</p><ul className="plat-statlist"><li>Monthly payment <b>{money(answer.monthly_payment)}</b></li>
      <li>Total interest <b>{money(answer.total_interest)}</b></li><li>Cash after payment <b>{money(answer.base_cash_after_payment)}</b></li>
      <li>Stressed cash after payment <b>{money(answer.stressed_cash_after_payment)}</b></li>
      {answer.expansion_cash_after_payment!=null&&<li>Cash after payment, with the expansion <b>{money(answer.expansion_cash_after_payment)}</b></li>}
      {answer.payback_months!=null&&<li>Investment paid back from the extra cash in <b>{answer.payback_months.toFixed(1)} months</b></li>}
      {answer.base_dscr!=null&&<li>Debt-service cover (normal) <b>{answer.base_dscr.toFixed(2)}×</b></li>}
      {answer.stressed_dscr!=null&&<li>Debt-service cover (stressed) <b>{answer.stressed_dscr.toFixed(2)}×</b>{" "}
        {(()=>{const v=verdict(answer.stressed_dscr);return v?<span className={"plat-pill "+v[1]}>{v[0]}</span>:null;})()}</li>}</ul>
      <p className="plat-muted">Debt-service cover is monthly net cash divided by the instalment; below 1.0× the business cannot pay from operations alone.</p>
      <p role="note">{reading(answer.base_cash_after_payment, answer.stressed_cash_after_payment)}</p>
      <div className="plat-chart"><ResponsiveContainer><LineChart data={answer.schedule}><XAxis dataKey="month"/><YAxis/><Tooltip formatter={v=>money(v)}/>
        <CartesianGrid vertical={false}/><Line dataKey="balance" type="monotone" stroke={pal.chart.indigo} dot={false}/></LineChart></ResponsiveContainer></div></Panel>}
  </Page>;
}



type ModelInputRow={feature:string;label:string;value:number;min:number;max:number;source:string;source_label:string};
type ModelInputsData={available:boolean;reason?:string;inputs:ModelInputRow[];notes?:string[];amount?:{min:number;max:number;note:string}};

/** Read-only: what the credit model reads from this enterprise's records today. Nobody edits
 *  these numbers here: the owner changes the records themselves, and an officer can correct a
 *  scored case in the Queue. Debts (principal, rate) are kept for repayment tracking; the
 *  model has no debt input, so they do not change the score. */
function ModelInputs({enterprise}:{enterprise:number}){
  const data=useResource<ModelInputsData>("/enterprises/"+enterprise+"/model-inputs");
  const d=data.data;
  return <Panel title="What the credit model reads from these records (read-only)">
    <Status error={data.error} busy={data.busy}/>
    {d&&!d.available&&<p className="plat-muted">{d.reason}</p>}
    {d&&d.available&&<>
      <Records name="model-inputs" columns={["input","value_now","model_range","comes_from"]} rows={[
        ...d.inputs.map((r,i)=>({id:i+1,input:r.label,value_now:Number(r.value.toFixed(r.value>=100?0:3)),model_range:`${r.min}–${r.max}`,comes_from:r.source_label})),
        ...(d.amount?[{id:d.inputs.length+1,input:"Loan amount requested",value_now:"—",model_range:`${money(d.amount.min)}–${money(d.amount.max)}`,comes_from:d.amount.note}]:[]),
      ] as Row[]}/>
      {d.notes?.map(n=><p key={n} className="plat-muted">{n}</p>)}
      <p className="plat-muted">These update as you add bank and wallet transactions and keep the profile current. You cannot type them in: they are measured from your records. The debts above (principal, rate, monthly payment) track your repayments; the model has no debt input, so they do not change the score.</p>
    </>}
  </Panel>;
}
