import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "./researchApi";
import type { ModelCard, ScoreResponse } from "./researchApi";
import { call, Editor, EnterpriseCombobox, exportRows, money, Page, Panel, percent, Records, Status, today, useResource } from "./client";
import type { Enterprise, Field, Row } from "./client";
import EvidenceFiles from "./EvidenceFiles";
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

type Overview = {income:number;expense:number;cash_flow:number;cash_balance:number;invoices_due:number;payables_due:number;debt_outstanding:number;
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
  const sectorCounts = Object.entries(enterprises.reduce<Record<string,number>>((acc, e) => {
    const k = e.sector || "Other"; acc[k] = (acc[k] || 0) + 1; return acc;
  }, {})).map(([sector, count]) => ({ sector, count }));
  const entFiltered = enterprises.filter(e => {
    const q = entSearch.trim().toLowerCase();
    return !q || [e.id, e.name, e.sector, e.district, e.state].some(v => String(v ?? "").toLowerCase().includes(q));
  });
  const entPages = Math.max(1, Math.ceil(entFiltered.length / 10));
  const entCur = Math.min(entPage, entPages - 1);
  const entSlice = entFiltered.slice(entCur * 10, (entCur + 1) * 10);
  return <Page title="Financial command centre" description={enterprise.name+" · "+enterprise.district+", "+enterprise.state}>
    <div className="plat-hero"><div><span>FINANCIAL INTELLIGENCE</span><h2>See the full picture of your business.</h2>
      <p>Track cash, run simulations and follow the evidence behind each credit review.</p>
      <Link className="plat-primary" to="/registry">Open your registry →</Link></div><div className="plat-hero-graphic" aria-hidden="true"><i/><i/><i/><strong>₹</strong></div></div>
    <Status error={overview.error} busy={overview.busy}/>
    <div className="plat-kpis">{kpis.map(([label,value,path])=><Link to={"/"+path} key={label}><small>{label}</small><strong>{value}</strong><span>View detail ↗</span></Link>)}</div>
    <div className="plat-split"><Panel title="Monthly cash movement">
      {d?.monthly.length ? <div className="plat-chart"><ResponsiveContainer><BarChart data={d.monthly}>
        <CartesianGrid vertical={false} stroke={pal.border}/><XAxis dataKey="month"/><YAxis/><Tooltip formatter={value=>money(value)}/>
        <Legend/><Bar dataKey="income" isAnimationActive={false} fill={pal.accent} radius={[5,5,0,0]}/><Bar dataKey="expense" isAnimationActive={false} fill={pal.refer} radius={[5,5,0,0]}/>
      </BarChart></ResponsiveContainer></div> : <p className="plat-empty">Add income and expenses to populate the cash-flow chart.</p>}
    </Panel><Panel title="Upcoming obligations">
      {d && <dl className="plat-facts"><dt>Supplier payables</dt><dd>{money(d.payables_due)}</dd><dt>Recorded debt principal</dt><dd>{money(d.debt_outstanding)}</dd>
      <dt>Invoice balance</dt><dd>{money(d.invoices_due)}</dd></dl>}
      <div className="plat-links"><Link to="/planning">Run a stress scenario ↗</Link><Link to="/workflow">Check credit review progress ↗</Link><Link to="/portfolio">Track repayment obligations ↗</Link></div>
    </Panel></div>
    {enterprises.length > 1 && (
      <div className="plat-split" style={{ marginTop: 16 }}>
        <Panel title={`All enterprises in workspace (${entFiltered.length})`}>
          <div className="plat-tools" style={{ marginBottom: 8 }}>
            <input type="search" placeholder="Search enterprises…" value={entSearch} onChange={e=>{setEntSearch(e.target.value);setEntPage(0);}} />
          </div>
          <div className="plat-table"><table aria-label="Workspace enterprises">
            <thead><tr><th>ID</th><th>Enterprise</th><th>Sector</th><th>District</th><th>State</th><th>Action</th></tr></thead>
            <tbody>{entSlice.map(e => (
              <tr key={e.id} className={e.id === enterprise.id ? "highlight" : ""}>
                <td>{e.id}</td><td><strong>{e.name}</strong></td><td>{e.sector}</td><td>{e.district}</td><td>{e.state}</td>
                <td>{onSelectEnterprise && <button type="button" onClick={() => onSelectEnterprise(e.id)}>
                  {e.id === enterprise.id ? "Active" : "Inspect"}
                </button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
          <div className="plat-tools plat-paging">
            <small>{entFiltered.length} enterprises · page {entCur + 1} of {entPages}</small>
            {entPages > 1 && <>
              <button type="button" disabled={entCur === 0} onClick={() => setEntPage(entCur - 1)}>←</button>
              <button type="button" disabled={entCur + 1 >= entPages} onClick={() => setEntPage(entCur + 1)}>→</button>
            </>}
          </div>
        </Panel>
        <Panel title="Enterprises by sector">
          <div className="plat-chart"><ResponsiveContainer><BarChart data={sectorCounts}>
            <CartesianGrid vertical={false} stroke={pal.border}/><XAxis dataKey="sector" tick={{ fontSize: 11 }}/><YAxis allowDecimals={false}/><Tooltip/>
            <Bar dataKey="count" name="Enterprises" isAnimationActive={false} fill={pal.cyan} radius={[5,5,0,0]}/>
          </BarChart></ResponsiveContainer></div>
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
  const [csv,setCsv] = useState("");
  const [preview,setPreview] = useState<unknown>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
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
  async function importCsv(commit:boolean) {
    setBusy(true);setError("");
    try {setPreview(await call(base+"/transactions/import","POST",{csv_text:csv,preview:!commit}));if(commit)records.reload();}
    catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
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
      <div className="plat-segments" style={{ margin: 0 }}>{["profile",...Object.keys(fields),"files"].map(key=><button key={key} className={collection===key?"selected":""}
        onClick={()=>{setCollection(key);setRecord(undefined);}}>{key}</button>)}</div>
    </div>
    {readOnly ? (collection==="files" ? <EvidenceFiles enterprise={enterprise.id} all readOnly/> : collection==="profile" ? <Panel title={enterprise.name}><Records rows={enterprises} columns={["name","applicant_name","sector","district","state","employee_count"]} onSelect={row=>onSelectEnterprise?.(row.id)}/></Panel> : <Panel title={`Saved ${collection} for ${enterprise.name}`}><Status error={records.error} busy={records.busy}/><Records rows={records.data||[]} columns={fields[collection].map(f=>f.name)}/></Panel>) : collection==="files" ? <EvidenceFiles enterprise={enterprise.id} all/> : <div className="plat-split"><Panel title={collection==="profile" ? (creatingEnterprise ? "Add new enterprise" : "Edit enterprise profile: " + enterprise.name) : (record ? "Edit record" : "Add "+collection+" record")}>
      {collection==="profile" && (
        <div className="plat-tools" style={{ marginBottom: 10 }}>
          <button type="button" onClick={()=>setCreatingEnterprise(!creatingEnterprise)}>
            {creatingEnterprise ? "← Back to edit selected" : "+ Add new enterprise"}
          </button>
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
        if(record){await call(dest+"/"+record.id,"PUT",{...values,version:record.version});setRecord(undefined);}
        else await call(dest,"POST",values);
        records.reload();if(collection==="accounts")accounts.reload();
      }} />
      <Status error={error}/>
      {record && (
        <div className="plat-tools" style={{ marginTop: 8 }}>
          <button type="button" onClick={()=>setRecord(undefined)}>Cancel edit</button>
          <button type="button" onClick={async ()=>{
            setError("");
            try {
              await call(base+"/"+collection+"/"+record.id, "DELETE");
              setRecord(undefined);
              records.reload();
              if(collection==="accounts")accounts.reload();
            } catch(e) { setError((e as Error).message); }
          }}>Delete record</button>
        </div>
      )}
      {collection==="profile" && !creatingEnterprise && (
        <div className="plat-tools" style={{ marginTop: 8 }}>
          <button type="button" onClick={async ()=>{
            setError("");
            // Enterprises are archived, never deleted: the audit trail, workflows and loans are
            // kept and the enterprise disappears from every list. The server's own reason is shown
            // if it refuses (e.g. not the owner).
            if (!window.confirm(`Archive ${enterprise.name}? It disappears from every list; its records and audit history are kept.`)) return;
            try {
              await call(base, "DELETE");
              onChange();
            } catch(e) { setError((e as Error).message); }
          }}>Archive enterprise</button>
        </div>
      )}
    </Panel>{collection==="profile" ? (
      <Panel title={`All enterprises (${enterprises.length}) — click a row to unlock its subtabs`}>
        <Records rows={enterprises} columns={["name","sector","district","state","employee_count"]} name="registry-enterprises"
          onSelect={row=>{onSelectEnterprise?.(row.id);setCreatingEnterprise(false);}} />
      </Panel>
    ) : (
      <Panel title={`Saved ${collection} for ${enterprise.name}`}><Status error={records.error} busy={records.busy}/>
        <Records rows={records.data||[]} columns={fields[collection].slice(0,6).map(f=>f.name)} name={"registry-"+collection} onSelect={setRecord}/>
      </Panel>
    )}</div>}
    {record&&["transactions","invoices","payables"].includes(collection)&&<EvidenceFiles enterprise={enterprise.id} relation={collection.slice(0,-1)} recordId={record.id}/>}
    {!readOnly && collection==="transactions" && <Panel title="Import a CSV">
      <p>Use the account ID in the ledger. Required headers are posted_on, account_id, kind, category and amount.</p>
      <label>CSV file<input type="file" accept=".csv,text/csv" onChange={e=>{const file=e.currentTarget.files?.[0];if(file&&file.size<=150000)void file.text().then(t=>{setCsv(t);setPreview(undefined);});else if(file)setError("CSV exceeds 150 KB.");}}/></label>
      <label>CSV text<textarea rows={4} value={csv} onChange={e=>{setCsv(e.target.value);setPreview(undefined);}}/></label>
      <Status error={error}/><div className="plat-tools"><button disabled={busy||csv.length<10} onClick={()=>void importCsv(false)}>Preview import</button>
      <button disabled={busy||!preview} onClick={()=>void importCsv(true)}>Import records</button></div>
      {preview!==undefined && <pre>{JSON.stringify(preview,null,2)}</pre>}
    </Panel>}
  </Page>;
}

export function Assessment({enterprise}:{enterprise:number}) {
  const pal = useThemePalette();
  const [card,setCard] = useState<ModelCard>();
  const [sample,setSample] = useState(0);
  const [error,setError] = useState("");
  const [selected,setSelected] = useState<Row>();
  const history = useResource<Row[]>("/enterprises/"+enterprise+"/assessments");
  const score = selected?.result as ScoreResponse | undefined;
  const [source,setSource]=useState("");
  const [saving,setSaving]=useState(false);
  const fields=card?.features.filter(f=>f.feature!=="age") || [];
  const past=history.data?.find(r=>String(r.id)===source);
  const inputs=(past?.features || (sample>=0?card?.samples[sample]?.features:undefined)) as Record<string,number>|undefined;
  const inputType=past?"saved_assessment":inputs?"synthetic_sample":"manual_entry";
  return <Page title="Loan officer workspace" description="Create a model estimate using the original seven measured features. Each run records the inputs, model version and explanation.">
    <div className="plat-split"><Panel title="Model inputs">
      {!card && <button className="plat-primary" onClick={()=>void api.modelCard().then(setCard).catch(e=>setError(e.message))}>Load model feature definitions</button>}
      <Status error={error}/>{card && <><label>Starting profile<select value={sample} onChange={e=>setSample(+e.target.value)}>
        <option value={-1}>Enter measured values</option>{card.samples.map((s,i)=><option value={i} key={i}>{s.label}</option>)}</select></label>
        <label>Copy saved input values<select value={source} onChange={e=>setSource(e.target.value)}>
          <option value="">Use starting profile</option>{history.data?.map(row=><option key={row.id} value={row.id}>Assessment #{row.id}</option>)}
        </select></label>
        <form key={sample+":"+source} onSubmit={async event=>{
          event.preventDefault();setError("");setSaving(true);
          const form=new FormData(event.currentTarget);
          const features=Object.fromEntries(fields.map(f=>[f.feature,Number(form.get(f.feature))]));
          const input_sources=Object.fromEntries(fields.map(f=>[f.feature,inputs?.[f.feature]===features[f.feature]?inputType:"manual_entry"]));
          try{
            setSelected(await call("/enterprises/"+enterprise+"/assessments","POST",{features,input_sources,
              sample_label:past?"Copied assessment #"+past.id:sample>=0?card.samples[sample]?.label||"":""}));
            history.reload();
          }catch(e){setError((e as Error).message);}finally{setSaving(false);}
        }}><div className="plat-table"><table><thead><tr><th>Feature</th><th>Value</th><th>Unit and bounds</th><th>Starting source</th></tr></thead>
          <tbody>{fields.map(f=><tr key={f.feature}><th scope="row">{f.label}</th>
            <td><input required aria-label={f.label} type="number" min={f.min} max={f.max} step="any" name={f.feature} defaultValue={inputs?.[f.feature]}/></td>
            <td>{f.unit} · {f.min}–{f.max}</td><td>{inputType.split("_").join(" ")}</td></tr>)}</tbody>
        </table></div><button className="plat-primary" disabled={saving}>{saving?"Scoring…":"Score and save assessment"}</button></form></>}
    </Panel><Panel title="Historical assessments"><Status error={history.error} busy={history.busy}/>
      <Records rows={(history.data||[]).map(r=>({...r,probability:percent((r.result as ScoreResponse).probability),decision:(r.result as ScoreResponse).decision}))}
        columns={["id","sample_label","probability","decision","created_at"]} onSelect={setSelected}/>
    </Panel></div>
    {score && <Panel title={"Assessment #"+selected?.id}><div className="plat-tools"><strong>{percent(score.probability)} repayment estimate</strong>
      <span className="plat-pill">{score.decision}</span><small>{score.model_version}</small></div>
      <div className="plat-chart"><ResponsiveContainer><BarChart data={score.explanation.contributions} layout="vertical" margin={{left:30,right:12}}>
        <XAxis type="number"/><YAxis type="category" dataKey="label" width={112} tick={{fontSize:10}}/><Tooltip/><Bar dataKey="shap" fill={pal.accent}/>
      </BarChart></ResponsiveContainer></div><p>Contributions are measured in raw model log-odds. The probability is calibrated separately.</p>
      <h3>Model recourse</h3>{score.recourse.changes.length ? <ul>{score.recourse.changes.map(c=><li key={c.feature}>{c.plain_text}</li>)}</ul> : <p>{score.recourse.status.split("_").join(" ")}.</p>}
      <div className="plat-links"><Link to="/observatory">Compare alternatives in the observatory ↗</Link><Link to={"/workflow?assessment="+selected?.id}>Submit this assessment for review ↗</Link></div>
    </Panel>}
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
  const answer=active?.result as {monthly_payment:number;total_interest:number;stressed_cash_after_payment:number;base_cash_after_payment:number;
    schedule:{month:number;balance:number}[]} | undefined;
  return <Page title="Financial planning lab" description="Save amortisation and stress scenarios. Compare cash remaining before and after a change in revenue or costs.">
    <div className="plat-split"><Panel title="New stress scenario">
    {observation.data&&<div className="plat-source"><b>{observation.data.title} · {period}</b><p>{observation.data.value.toFixed(2)}%. Annual national observation.</p>
      <a href={observation.data.source_url} target="_blank" rel="noreferrer">Open official observation ↗</a>
      <label><input type="checkbox" checked={useObservation} onChange={e=>setObservation(e.target.checked)}/>Use this value as an illustrative expense shock</label>
    </div>}<Editor key={String(useObservation)} fields={[txt("name","Scenario name"),number("amount","Loan amount (₹)",50000),
      number("annual_rate","Annual interest (%)",12),{...number("months","Months",24),step:1},number("monthly_income","Monthly income (₹)",25000),
      number("monthly_expense","Monthly expense (₹)",15000),{name:"revenue_shock",label:"Revenue change (−0.2 = −20%)",type:"number",min:-1,max:1,initial:-0.2},
      {name:"expense_shock",label:"Expense change (0.1 = +10%)",type:"number",min:-1,max:3,initial:useObservation&&observation.data?Number((observation.data.value/100).toFixed(6)):0.1},number("investment_cost","Investment cost (₹)",0),
      number("incremental_monthly_income","Extra monthly income (₹)",0),number("incremental_monthly_expense","Extra monthly expense (₹)",0)]}
      button="Calculate and save" submit={async v=>{S(await call("/enterprises/"+enterprise+"/simulations","POST",{...v,observation_period:useObservation?period:null}));results.reload();}}/></Panel>
      <Panel title="Saved scenarios"><Status error={results.error}/><Records rows={results.data||[]} columns={["name","created_at"]} onSelect={S}/></Panel></div>
    {answer&&<Panel title={String(active?.name)}>
      <button onClick={()=>exportRows("creditsetu-amortisation",answer.schedule,["month","payment","principal","interest","balance"])}>Export payment schedule</button>
      <p>{(active?.configuration as {observation_period?:string}|undefined)?.observation_period&&"Expense scenario referenced an official annual inflation observation."}</p><ul className="plat-statlist"><li>Monthly payment <b>{money(answer.monthly_payment)}</b></li>
      <li>Total interest <b>{money(answer.total_interest)}</b></li><li>Cash after payment <b>{money(answer.base_cash_after_payment)}</b></li>
      <li>Stressed cash after payment <b>{money(answer.stressed_cash_after_payment)}</b></li></ul>
      <div className="plat-chart"><ResponsiveContainer><LineChart data={answer.schedule}><XAxis dataKey="month"/><YAxis/><Tooltip formatter={v=>money(v)}/>
        <CartesianGrid vertical={false}/><Line dataKey="balance" type="monotone" stroke={pal.accent} dot={false}/></LineChart></ResponsiveContainer></div></Panel>}
  </Page>;
}

