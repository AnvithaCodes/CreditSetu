import { useState } from "react";
import type { FormEvent } from "react";
import { call, Editor, Panel, Status, today } from "./client";

type Check = {label:string;status:string;excerpt:string|null;
  citation:{id:string;label:string;url:string;published:string;sha256:string}|null};
const status:Record<string,string> = {
  term_found:"Disclosure term found",
  review_omission:"Check possible omission",
  no_indexed_clause:"No matching indexed clause",
};

export default function DocumentScreening({task,canRecord,onRecord}:{
  task:number;canRecord:boolean;onRecord:()=>void;
}) {
  const [checks,setChecks]=useState<Check[]>([]);
  const [selected,setSelected]=useState<Check>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function examine(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values=Object.fromEntries(new FormData(event.currentTarget));
    setChecks([]);setSelected(undefined);setBusy(true);setError("");
    try {
      const report=await call<{checks:Check[]}>("/workflow-tasks/"+task+"/document-screening","POST",values);
      setChecks(report.checks);
    } catch(issue) {
      setError((issue as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <Panel title="Digital lending disclosure screening">
    <p className="plat-muted">Paste text from a commercial bank’s KFS or digital loan agreement. The local screen highlights four disclosure terms and supplies indexed citations. Review the complete document and applicable rules before recording a finding.</p>
    <form onSubmit={examine}>
      <label>Document date<input name="as_of" type="date" required defaultValue={today()}/></label>
      <label>Disclosure text<textarea name="text" placeholder="Paste extracted disclosure text" rows={5} required minLength={25} maxLength={40000}/></label>
      <button disabled={busy} type="submit" className="plat-primary">Screen disclosure text</button>
    </form>
    <Status busy={busy} error={error}/>
    {!!checks.length&&<div className="plat-table"><table>
      <thead><tr><th>Disclosure</th><th>Screening</th><th>Text excerpt</th><th>Indexed source</th>{canRecord&&<th>Review</th>}</tr></thead>
      <tbody>{checks.map(check=><tr key={check.label}><th scope="row">{check.label}</th><td>{status[check.status]}</td>
        <td>{check.excerpt||"—"}</td>
        <td>{check.citation?<a href={check.citation.url} target="_blank" rel="noreferrer">{check.citation.label} · {check.citation.published}</a>:"—"}</td>
        {canRecord&&<td>{check.citation&&<button onClick={()=>setSelected(check)}>Review finding</button>}</td>}</tr>)}</tbody>
    </table></div>}
    {selected?.citation&&<Editor key={selected.label} fields={[{name:"note",label:"Reviewed finding note"}]}
      submit={async values=>{await call("/workflow-tasks/"+task+"/findings","POST",{clause_id:selected.citation!.id,note:values.note});
        onRecord();setSelected(undefined);}} button={"Record finding for "+selected.label}/>}
  </Panel>;
}
