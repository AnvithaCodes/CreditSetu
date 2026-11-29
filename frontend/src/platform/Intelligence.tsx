import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { call, Editor, money, Page, Panel, pretty, Status, useResource } from "./client";
import { useThemePalette } from "./themePalette";

type Scheme = {id:string;name:string;floor:number;ceiling:number;prior:boolean;matches:boolean;source:string};
type Saved = Scheme & {amount:number;repaid_tarun:boolean;stage:string;note:string;updated_at:string};

export function Financing({enterprise}:{enterprise?:number}) {
  const pal = useThemePalette();
  const [criteria,C]=useState({amount:50000,repaid_tarun:false});
  const [selection,S]=useState("");
  const items=useResource<Scheme[]>("/schemes?amount="+criteria.amount+"&repaid_tarun="+criteria.repaid_tarun);
  const endpoint=enterprise ? "/enterprises/"+enterprise+"/financing-options" : null;
  const saved=useResource<Saved[]>(endpoint);
  const option=items.data?.find(s=>s.id===selection) || saved.data?.find(s=>s.id===selection);
  const previous=saved.data?.find(s=>s.id===selection);
  const bands=items.data?.map(s=>({...s, range:[s.floor,s.ceiling]})) || [];

  return <Page title="Financing discovery" description="Compare published PMMY bands, track lender follow-ups and check the official conditions. Lenders make the eligibility decision.">
    <div className="plat-split"><Panel title="Match a financing band"><Editor fields={[
      {name:"amount",label:"Amount sought (₹)",type:"number",min:1,max:100000000,step:1,initial:criteria.amount},
      {name:"repaid_tarun",label:"A previous Tarun loan was successfully repaid",type:"checkbox"},
    ]} reset={false} button="Check published bands" submit={async v=>{C(v as typeof criteria);S("");}}/>
    <Status error={items.error} busy={items.busy}/></Panel>
    <Panel title="Published amount ranges">
      <div className="plat-chart"><ResponsiveContainer><BarChart data={bands} layout="vertical" margin={{right:24}}>
        <CartesianGrid horizontal={false}/><XAxis type="number" tickFormatter={v=>v/100000+"L"} domain={[0,2000000]}/>
        <YAxis type="category" dataKey="name" width={110} tick={{fontSize:11}}/>
        <Tooltip formatter={v=>Array.isArray(v)?v.map(n=>money(Number(n))).join(" to "):money(Number(v))}/>
        {criteria.amount<=2000000&&<ReferenceLine x={criteria.amount} stroke={pal.refer} strokeWidth={2}/>}
        <Bar dataKey="range" name="Published band" fill={pal.accent} isAnimationActive={false}/>
      </BarChart></ResponsiveContainer></div>
      <p className="plat-muted">The orange line shows the requested amount when it falls within the chart. L means lakh.</p>
    </Panel></div>
    <div className="plat-kpis">{items.data?.map(s=><section key={s.id} className="plat-panel"><h2>{s.name}</h2>
      <p>{s.floor ? "Above "+money(s.floor)+" to " : "Up to "}{money(s.ceiling)}</p>
      {s.prior&&<p>Previous Tarun repayment required.</p>}<span className={"plat-pill "+(s.matches?"matched":"")}>{s.matches?"Matches selected conditions":"Outside selected conditions"}</span>
      <div className="plat-links"><a href={s.source} target="_blank" rel="noreferrer">Official scheme details ↗</a>
        {endpoint&&<button onClick={()=>S(s.id)}>Shortlist</button>}</div></section>)}</div>
    {endpoint&&<Panel title="Enterprise financing shortlist"><Status busy={saved.busy} error={saved.error}/>
      {!!saved.data?.length&&<div className="plat-table"><table><thead><tr><th>Band</th><th>Amount sought</th><th>Screening</th><th>Progress</th><th>Action</th></tr></thead>
        <tbody>{saved.data.map(s=><tr key={s.id}><th scope="row">{s.name}</th><td>{money(s.amount)}</td>
          <td>{s.matches?"Matches selected conditions":"Outside selected conditions"}</td><td>{pretty(s.stage)}</td>
          <td><button onClick={()=>S(s.id)}>Edit {s.name}</button></td></tr>)}</tbody></table></div>}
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

