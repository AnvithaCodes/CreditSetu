import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Editor, GridTable, Page, Panel, Status, call, money, pretty, useResource } from "./client";
import { Button } from "../components/ui";
import { useThemePalette } from "./themePalette";

type Scheme = {id:string;name:string;floor:number;ceiling:number;prior:boolean;matches:boolean;source:string;reason?:string|null;above_published_limit?:boolean};
type Saved = Scheme & {amount:number;repaid_tarun:boolean;stage:string;note:string;updated_at:string};

export function Financing({enterprise}:{enterprise?:number}) {
  const pal = useThemePalette();
  const [criteria,C]=useState({amount:50000,repaid_tarun:false});
  const [selection,S]=useState("");
  const items=useResource<Scheme[]>("/schemes?amount="+criteria.amount+"&repaid_tarun="+criteria.repaid_tarun);
  const endpoint=enterprise ? "/enterprises/"+enterprise+"/financing-options" : null;
  const saved=useResource<Saved[]>(endpoint);
  // The newest loan application of this enterprise, so the amount to check can come from it.
  const applications=useResource<{id:number;title:string;requested_amount:number}[]>(enterprise ? "/workflows?enterprise_id="+enterprise : null);
  const latestApplication=applications.data?.find(a=>a.requested_amount>0);
  const option=items.data?.find(s=>s.id===selection) || saved.data?.find(s=>s.id===selection);
  const previous=saved.data?.find(s=>s.id===selection);
  const bands=items.data?.map(s=>({...s, range:[s.floor,s.ceiling]})) || [];

  return <Page title="Financing discovery" description="Compare the published PMMY bands, track lender follow-ups and check the official conditions. This is a screen of published rules, not an application or a lender decision.">
    <div className="plat-split"><Panel title="Match a financing band"><Editor fields={[
      {name:"amount",label:"Amount sought (₹)",type:"number",min:1,max:100000000,step:1,initial:criteria.amount},
      {name:"repaid_tarun",label:"A previous Tarun loan was successfully repaid",type:"checkbox"},
    ]} reset={false} button="Check published bands" submit={async v=>{C(v as typeof criteria);S("");}}/>
    {latestApplication&&<p className="plat-muted">Your latest application, {latestApplication.title}, asks for {money(latestApplication.requested_amount)}.{" "}
      <Button size="sm" variant="secondary" onClick={()=>{C({...criteria,amount:Math.round(latestApplication.requested_amount)});S("");}}>Check that amount</Button></p>}
    <Status error={items.error} busy={items.busy}/>
    {items.data?.[0]?.above_published_limit&&<p role="status" className="plat-error">This amount is above the highest published PMMY limit of {money(2000000)}, so no band covers it.</p>}</Panel>
    <Panel title="Published amount ranges">
      <div className="plat-chart"><ResponsiveContainer><BarChart data={bands} layout="vertical" margin={{right:24}}>
        <CartesianGrid horizontal={false}/><XAxis type="number" tickFormatter={v=>v/100000+"L"} domain={[0,2000000]}/>
        <YAxis type="category" dataKey="name" width={110} tick={{fontSize:11}}/>
        <Tooltip formatter={v=>Array.isArray(v)?v.map(n=>money(Number(n))).join(" to "):money(Number(v))}/>
        {criteria.amount<=2000000&&<ReferenceLine x={criteria.amount} stroke={pal.chart.saffron} strokeWidth={2}/>}
        <Bar dataKey="range" name="Published band" fill={pal.chart.indigo} isAnimationActive={false}/>
      </BarChart></ResponsiveContainer></div>
      <p className="plat-muted">The saffron line shows the requested amount when it falls within the chart. L means lakh.</p>
    </Panel></div>
    <div className="plat-kpis">{items.data?.map(s=><section key={s.id} className="plat-panel"><h2>{s.name}</h2>
      <p>{s.floor ? "Above "+money(s.floor)+" to " : "Up to "}{money(s.ceiling)}</p>
      {s.prior&&<p>Previous Tarun repayment required.</p>}<span className={"plat-pill "+(s.matches?"matched":"")}>{s.matches?"Matches selected conditions":"Outside selected conditions"}</span>
      {!s.matches&&s.reason&&<p className="plat-muted">{s.reason}</p>}
      <div className="plat-links"><a href={s.source} target="_blank" rel="noreferrer">Official scheme details ↗</a>
        {endpoint&&<Button size="sm" variant="secondary" onClick={()=>S(s.id)}>Shortlist</Button>}</div></section>)}</div>
    {endpoint&&<Panel title="Enterprise financing shortlist"><Status busy={saved.busy} error={saved.error}/>
      {!!saved.data?.length&&<GridTable caption="Enterprise financing shortlist" headers={["Band","Amount sought","Screening","Progress","Action"]} numeric={[1]}
        rows={saved.data.map(s=>({key:s.id,cells:[<strong key="n">{s.name}</strong>,money(s.amount),
          s.matches?"Matches selected conditions":"Outside selected conditions",pretty(s.stage),
          <Button key="e" size="sm" variant="secondary" onClick={()=>S(s.id)}>Edit {s.name}</Button>]}))}/>}
      {!saved.data?.length&&!saved.busy&&<p className="plat-empty">Use Shortlist on a band to track its follow-up.</p>}
      {option&&<Editor key={option.id+":"+criteria.amount+":"+criteria.repaid_tarun} fields={[
        {name:"amount",label:"Shortlisted amount (₹)",type:"number",min:1,max:100000000,step:1,initial:previous?.amount ?? criteria.amount},
        {name:"repaid_tarun",label:"Prior Tarun loan repaid",type:"checkbox",initial:previous?.repaid_tarun ?? criteria.repaid_tarun},
        {name:"stage",label:"Progress",options:["researching","collecting_documents","contacted_lender","archived"].map(value=>({value,label:pretty(value)})),initial:previous?.stage ?? "researching"},
        {name:"note",label:"Follow-up note",initial:previous?.note ?? "",optional:true},
      ]} button={"Save "+option.name} submit={async v=>{await call(endpoint+"/"+option.id,"PUT",{...v,note:v.note||""});saved.reload();S("");}}/>}
    </Panel>}
  </Page>;
}

