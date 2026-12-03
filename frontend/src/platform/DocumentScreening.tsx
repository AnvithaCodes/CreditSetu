import { useState } from "react";
import type { FormEvent } from "react";
import { call, Editor, GridTable, Panel, Status, today } from "./client";
import { Button, Input, Textarea } from "../components/ui";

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
    <form onSubmit={examine} className="plat-form">
      <Input label="Document date" name="as_of" type="date" required defaultValue={today()}/>
      <Textarea label="Disclosure text" name="text" placeholder="Paste extracted disclosure text" rows={5} required minLength={25} maxLength={40000}/>
      <div className="plat-form__actions"><Button disabled={busy} type="submit">Screen disclosure text</Button></div>
    </form>
    <Status busy={busy} error={error}/>
    {!!checks.length&&<GridTable caption="Disclosure screening results"
      headers={["Disclosure","Screening","Text excerpt","Indexed source",...(canRecord?["Review"]:[])]}
      rows={checks.map(check=>({key:check.label,cells:[
        <strong key="l">{check.label}</strong>, status[check.status], check.excerpt||"—",
        check.citation?<a key="c" href={check.citation.url} target="_blank" rel="noreferrer">{check.citation.label} · {check.citation.published}</a>:"—",
        ...(canRecord?[check.citation?<Button key="r" size="sm" variant="secondary" onClick={()=>setSelected(check)}>Review finding</Button>:null]:[]),
      ]}))}/>}
    {selected?.citation&&<Editor key={selected.label} fields={[{name:"note",label:"Reviewed finding note"}]}
      submit={async values=>{await call("/workflow-tasks/"+task+"/findings","POST",{clause_id:selected.citation!.id,note:values.note});
        onRecord();setSelected(undefined);}} button={"Record finding for "+selected.label}/>}
  </Panel>;
}
