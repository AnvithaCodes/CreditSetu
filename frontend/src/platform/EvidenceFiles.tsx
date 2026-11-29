import { useState } from "react";
import { API, Panel, Status, useResource } from "./client";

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
        const response=await fetch(API+base+"?"+args,{method:"POST",body:file,credentials:"same-origin"});
        if(!response.ok){const value=await response.json();throw Error(value.detail || "Upload failed");}
        form.reset();files.reload();
      }catch(e){E((e as Error).message);}finally{W(false);}
    }}>
      <label>Evidence file<input name="evidence" type="file" accept=".pdf,.png,.jpg,.jpeg" required/></label>
      <button type="submit" disabled={working}>{working?"Uploading…":"Attach evidence"}</button>
    </form>}
    <Status error={error||files.error} busy={files.busy}/>
    {files.data?.length ? <div className="plat-table"><table><thead><tr><th>File</th><th>Linked record</th><th>Size</th><th>Fingerprint</th></tr></thead>
      <tbody>{files.data.map(f=><tr key={f.id}>
        <td><a href={API+base+"/"+f.id+"/download"}>{f.name}</a></td>
        <td>{f.relation}{f.record_id&&" #"+f.record_id}</td><td>{Math.ceil(f.size/1024)} KB</td>
        <td title={f.sha256}>{f.sha256.slice(0,12)}…</td>
      </tr>)}</tbody></table></div>:!files.busy&&<p className="plat-empty">No attachments for this view.</p>}
  </Panel>;
}
