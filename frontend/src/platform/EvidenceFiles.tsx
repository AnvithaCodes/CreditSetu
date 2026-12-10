import { apiInit, apiUrl } from "../lib/apiUrl";
import { downloadApiFile } from "../lib/nativeDownloads";
import { ensureFreshSession } from "../api";
import { useState } from "react";
import { API, GridTable, Panel, Status, useResource } from "./client";
import { Button, Input } from "../components/ui";

type Item={id:number;name:string;relation:string;record_id:number|null;sha256:string;size:number;created_at:string};
export default function EvidenceFiles({enterprise,relation="enterprise",recordId,all=false,readOnly=false}:{
  enterprise:number;relation?:string;recordId?:number;all?:boolean;readOnly?:boolean;
}) {
  const base="/enterprises/"+enterprise+"/files";
  const files=useResource<Item[]>(base+(all?"":"?relation="+relation+(recordId?"&record_id="+recordId:"")));
  const [error,E]=useState(""),[working,W]=useState(false);
  return <Panel title={all?"Evidence library":"Evidence for this record"}>
    <p>PDF, PNG or JPEG up to 5 MB. Access follows the enterprise membership.</p>
    {!readOnly && <form className="plat-tools" onSubmit={async event=>{
      event.preventDefault();
      const form=event.currentTarget,file=new FormData(form).get("evidence");
      if(!(file instanceof File)||!file.size)return;
      if(file.size>5*1024*1024){E("File exceeds 5 MB");return;}
      W(true);E("");
      try{
        const args=new URLSearchParams({name:file.name,relation});
        if(recordId)args.set("record_id",String(recordId));
        await ensureFreshSession();
        const response = await fetch(apiUrl(API + base + "?" + args), apiInit({ method: "POST", body: file }));
        if(!response.ok){const value=await response.json();throw Error(value.detail || "Upload failed");}
        form.reset();files.reload();
      }catch(e){E((e as Error).message);}finally{W(false);}
    }}>
      <Input label="Evidence file" name="evidence" type="file" accept=".pdf,.png,.jpg,.jpeg" required/>
      <Button type="submit" variant="secondary" disabled={working}>{working?"Uploading…":"Attach evidence"}</Button>
    </form>}
    <Status error={error||files.error} busy={files.busy}/>
    {files.data?.length ? <GridTable caption="Evidence files" headers={["File","Linked record","Size","Fingerprint"]} numeric={[2]} literal={[0,3]}
      rows={files.data.map(f=>({key:f.id,cells:[
        // Fetched with the session (in the app the bearer token rides on no plain link), then saved.
        <a key="f" href={apiUrl(API + base + "/" + f.id + "/download")} onClick={event=>{
          event.preventDefault();E("");
          downloadApiFile(API + base + "/" + f.id + "/download", f.name).catch(e=>E((e as Error).message));
        }}>{f.name}</a>,
        <>{f.relation}{f.record_id&&" #"+f.record_id}</>, `${Math.ceil(f.size/1024)} KB`,
        <span key="h" title={f.sha256}>{f.sha256.slice(0,12)}…</span>,
      ]}))}/>:!files.busy&&<p className="plat-empty">No attachments for this view.</p>}
  </Panel>;
}
