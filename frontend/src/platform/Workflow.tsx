import { apiWebSocketUrl } from "../lib/apiUrl";
import { tokenMode } from "../lib/platform";
import { accessToken } from "../lib/tokenStore";
import { Link, useSearchParams } from "react-router-dom";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { getDemoStatus, subscribeDemoStatus } from "../demo/offline";
import { Background, Controls, ReactFlow, MarkerType, Position, applyNodeChanges } from "@xyflow/react";
import type { Connection, Node, Edge } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { call, Editor, EnterpriseCombobox, GridTable, Page, Panel, percent, pretty, Status, useResource } from "./client";
import { Button, Tabs } from "../components/ui";
import type { Enterprise, Row, User } from "./client";
import { useThemePalette } from "./themePalette";
import EvidenceFiles from "./EvidenceFiles";
import DocumentScreening from "./DocumentScreening";

type Task = { id:number; title:string; description:string; status:string; ready:boolean; estimated_duration:number;
  assigned_officer_id:number|null; x:number; y:number };
type Person = {id:number;display_name:string;role:string};
type Review = {id:number;task_id:number;reviewer_id:number;responded_at?:string;body?:string};
type WorkflowState = {id:number;title:string;version:number;status:string;tasks:Task[];edges:{id:number;source:number;target:number;active?:boolean}[];
  implicit_dependencies?:{source:number;target:number}[];
  critical_path:number[];estimated_duration:number;progress:number;people:Person[];
  messages:{id:number;body:string;author_id:number}[];events:{version:number;op?:string;event_type?:string}[];peer_reviews:Review[]};
const statuses = ["pending", "in_progress", "awaiting_evidence", "awaiting_review", "completed", "skipped", "cancelled"];

export default function Workflow({ enterprise, user, enterprises = [], onSelectEnterprise }: {enterprise:number;user:User;enterprises?:Enterprise[];onSelectEnterprise?:(id:number)=>void}) {
  const palette = useThemePalette();
  const [params]=useSearchParams();
  const targetWorkflow=Number(params.get("workflow"));
  const targetTask=Number(params.get("task"));
  const linkedAssessment=Number(params.get("assessment"));
  const assessments = useResource<Row[]>("/enterprises/"+enterprise+"/assessments");
  const listing = useResource<WorkflowState[]>("/workflows?enterprise_id=" + enterprise);
  const templates = useResource<{id:number;name:string;version:number}[]>(user.role === "applicant" ? null : "/workflow-templates?enterprise_id=" + enterprise);
  const [id, setId] = useState<number|undefined>(targetWorkflow || undefined);
  const [snapshot, setSnapshot] = useState<WorkflowState>();
  const [selection, setSelection] = useState<number|undefined>(targetTask || undefined);
  const [view, setView] = useState("Graph");
  const [error, setError] = useState("");
  const [connected, setConnected] = useState(false);
  // On the bundled demo data there is no server to push updates; say so instead of "Reconnecting".
  const onFixtures = useSyncExternalStore(subscribeDemoStatus, getDemoStatus, getDemoStatus).fixtures;

  const active = id ?? listing.data?.[0]?.id;
  useEffect(()=>{if(targetWorkflow)setId(targetWorkflow);if(targetTask)setSelection(targetTask);},[targetWorkflow,targetTask]);
  const editable = user.role !== "applicant";
  useEffect(() => {
    if (!active) return;
    let live = true;
    let timer = 0;
    let socket: WebSocket | undefined;
    setSnapshot(undefined);
    function connect() {
      // Token mode (the app): the access token rides in the subprotocol list, since a browser
      // WebSocket can't send an Authorization header. The web app's cookie needs nothing.
      const token = tokenMode() ? accessToken() : null;
      socket = new WebSocket(
        apiWebSocketUrl(`/api/platform/workflows/${active}/live`),
        token ? ["bearer", token] : undefined,
      );
      socket.onopen = () => { if (live) setConnected(true); };
      socket.onmessage = message => {
        const decoded = JSON.parse(message.data);
        const next = decoded.snapshot || decoded.data || decoded;
        if (live && Array.isArray(next.tasks)) setSnapshot(current => !current || next.version >= current.version ? next : current);
      };
      socket.onclose = () => {
        if (live) { setConnected(false); timer = window.setTimeout(connect, 2500); }
      };
    }
    call<WorkflowState>("/workflows/" + active).then(next => {
      if (live) setSnapshot(current => !current || next.version >= current.version ? next : current);
    }).catch(e => { if (live) setError(e.message); });
    if (editable) connect();
    return () => { live = false; window.clearTimeout(timer); socket?.close(); };
  }, [active, editable]);

  async function mutate(operation: Record<string, unknown>) {
    if (!snapshot) return;
    setError("");
    try {
      const committed = await call<WorkflowState>("/workflows/" + snapshot.id, "PATCH", {version:snapshot.version, ...operation});
      setSnapshot(current=>!current||committed.version>=current.version?committed:current);
    } catch (e) {
      setError((e as Error).message);
      const fresh = await call<WorkflowState>("/workflows/" + snapshot.id).catch(() => undefined);
      if (fresh) setSnapshot(fresh);
      throw e;
    }
  }
  const findings = useResource<{id:number;source_url:string;source_label:string;note:string}[]>(selection && editable ? "/workflow-tasks/" + selection + "/findings" : null);
  const task = snapshot?.tasks?.find(t => t.id === selection) || snapshot?.tasks?.[0];
  const nodes = useMemo<Node[]>(() => (snapshot?.tasks || []).map((t, i) => ({ id:String(t.id),
    position:{ x:t.x ?? i % 3 * 215, y:t.y ?? Math.floor(i / 3) * 120 },
    sourcePosition:Position.Right, targetPosition:Position.Left,
    data:{ label:<><b>{t.title}</b><br/><small>{t.ready ? "Ready" : pretty(t.status)}</small></> },
    selected:t.id === (task?.id ?? selection), className:snapshot?.critical_path?.includes(t.id) ? "critical-node" : "" })), [snapshot, selection, task?.id]);
  const [canvasNodes, updateNodes] = useState<Node[]>([]);
  useEffect(()=>updateNodes(nodes),[nodes]);
  const explicit = snapshot?.edges || [];
  const dependencies = [
    ...explicit.map(edge => ({...edge,id:String(edge.id)})),
    ...(snapshot?.implicit_dependencies || []).filter(edge => !explicit.some(other =>
      other.source===edge.source && other.target===edge.target && other.active!==false
    )).map(edge => ({...edge,id:"implicit-"+edge.source+"-"+edge.target,active:true})),
  ];
  const edges: Edge[] = dependencies.map(edge => ({
    id:edge.id,source:String(edge.source),target:String(edge.target),type:"smoothstep",
    markerEnd:{type:MarkerType.ArrowClosed,color:palette.accent || "var(--accent)",width:20,height:20},
    style:{stroke:"var(--dag-edge)",strokeWidth:3,strokeDasharray:edge.id.startsWith("implicit-")||edge.active===false?"6 4":undefined,opacity:edge.active===false?.45:1},
  }));
  const changeSelection = (next:number) => setSelection(next);
  function connect(c: Connection) {
    if (c.source && c.target) void mutate({op:"add_edge",source:+c.source,target:+c.target}).catch(() => {});
  }
  const allTabs = ["Graph", "Task table", "Stage board", "Activity", "Task & Peer Review", "Disclosure Screening", "Evidence Files"];

  return <Page title="Credit workflow" description="Review dependencies, assignments and evidence from one shared application record.">
    <Status error={error} />

    {/* Top bar: Searchable Enterprise Combobox + Subtabs right at the top */}
    <div className="plat-tools" style={{ marginBottom: 14, flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 12 }}>
      {enterprises.length > 0 && (
        <EnterpriseCombobox
          enterprises={enterprises}
          value={enterprise}
          onChange={id => { onSelectEnterprise?.(id); setId(undefined); setSelection(undefined); }}
        />
      )}
    </div>

    {(() => {
      const viewBody = <>
    {snapshot && editable && (
      <div className="plat-tools" style={{ marginBottom: 12 }}>
        <span className="plat-pill">{onFixtures ? "Demo data · no live updates" : connected ? "Live connection" : "Reconnecting"}</span>
        <strong>{snapshot.title}</strong>
        <span>Revision {snapshot.version}</span>
        <span>{percent(snapshot.progress || 0)} complete</span>
        <span>Critical path: {snapshot.estimated_duration || 0} h</span>
        {task && <span>Selected: <strong>{task.title}</strong></span>}
      </div>
    )}

    {view === "Graph" ? (
      <div className="plat-split">
        <div>
          {snapshot ? (
            <Panel title={snapshot.title}>
              {!editable ? <p>Application status: {pretty(snapshot.status)}.</p> : (
                <>
                  <div className="plat-flow">
                    <ReactFlow colorMode="light" nodes={canvasNodes} edges={edges} fitView onNodesChange={changes=>updateNodes(current=>applyNodeChanges(changes,current))}
                      onNodeClick={(_, node) => changeSelection(+node.id)} onConnect={connect}
                      onNodeDragStop={(_, node) => {void mutate({op:"layout",task_id:+node.id,x:node.position.x,y:node.position.y}).catch(() => {});}}
                      onEdgesDelete={removed => {const edge=removed[0];if(edge)void mutate({op:"remove_edge",edge_id:+edge.id}).catch(() => {});}}>
                      <Background color={palette.border || "var(--border)"} /><Controls position="top-left" showZoom showFitView showInteractive />
                    </ReactFlow>
                  </div>
                  <div className="plat-split" style={{ marginTop: 14 }}>
                    <div><h3>Add review task (node)</h3><Editor fields={[{name:"title",label:"Task name"},{name:"estimated_duration",label:"Estimated hours",type:"number",min:1,initial:1}]}
                      button="Add task" submit={async v=>{await mutate({op:"create_task", task:v});}} /></div>
                    <div><h3>Add dependency (edge)</h3><Editor fields={[
                      {name:"source",label:"Prerequisite",options:snapshot.tasks.map(t=>({value:t.id,label:t.title}))},
                      {name:"target",label:"Dependent task",options:snapshot.tasks.map(t=>({value:t.id,label:t.title}))},
                    ]} button="Link tasks" submit={async v=>{await mutate({op:"add_edge",source:Number(v.source),target:Number(v.target)});}} /></div>
                  </div>
                  {["admin","supervisor"].includes(user.role)&&<div style={{ marginTop: 12 }}><Editor fields={[{name:"name",label:"Name for template version"}]} button="Publish template version" submit={async v=>{await call("/workflow-templates","POST",{workflow_id:snapshot.id,...v});templates.reload();}}/></div>}
                </>
              )}
            </Panel>
          ) : (
            <Panel title="Workflow DAG"><Status busy={listing.busy} error={listing.error}/><p className="plat-empty">Select or submit an application to view its DAG.</p></Panel>
          )}
        </div>
        <div>
          <Panel title="Submit an application"><Editor fields={[
            {name:"title",label:"Application title"}, {name:"requested_amount",label:"Requested amount (₹)",type:"number",min:1,optional:true},
            {name:"tenure_months",label:"Term (months)",type:"number",min:1,step:1,optional:true},
            {name:"assessment_id",label:"Linked assessment",optional:true,initial:linkedAssessment||undefined,
              options:(assessments.data||[]).map(a=>({value:a.id,label:"Assessment #"+a.id+" · "+(a.sample_label||"manual")}))},
            {name:"purpose",label:"Purpose",optional:true},
            ...(templates.data?.length ? [{name:"template_id",label:"Workflow template",optional:true,options:templates.data.map(t=>({value:t.id,label:t.name+" · "+t.version}))}] : []),
          ]} key={(assessments.data?.length||0)+":"+linkedAssessment} button="Submit workflow" submit={async values => {
            const next = await call<WorkflowState>("/workflows", "POST", {enterprise_id:enterprise,...values,submission_key:crypto.randomUUID()});
            setId(next.id); listing.reload();
          }} /></Panel>
          <Panel title="Application queue">
            <Status busy={listing.busy} error={listing.error} />
            {!listing.data?.length && <p className="plat-empty">Submit an application to create its review workflow.</p>}
            {listing.data?.map(w => <button className={"plat-choice " + (w.id === active ? "selected" : "")} key={w.id}
              onClick={() => {setId(w.id);setSelection(undefined);setError("");}}>{w.title}<small>{pretty(w.status)} · rev {w.version}</small></button>)}
          </Panel>
        </div>
      </div>
    ) : snapshot && editable ? (
      <Panel title={view}>
        {view === "Task table" && <GridTable caption="Workflow tasks" headers={["Task","Status","Assigned","Hours"]} numeric={[3]}
          rows={snapshot.tasks.map(t => ({ key: t.id, highlight: t.id===task?.id, cells: [
            <Button key="t" size="sm" variant="ghost" onClick={() => changeSelection(t.id)}>{t.title}</Button>,
            t.ready ? "Ready" : pretty(t.status), snapshot.people?.find(p=>p.id===t.assigned_officer_id)?.display_name || "Unassigned", t.estimated_duration,
          ] }))}/>}

        {view === "Stage board" && <div className="plat-kanban">{statuses.filter(s => snapshot.tasks.some(t=>t.status===s)).map(s=>
          <div key={s}><h3>{pretty(s)}</h3>{snapshot.tasks.filter(t=>t.status===s).map(t=><button key={t.id} onClick={()=>changeSelection(t.id)}>{t.title}</button>)}</div>)}</div>}

        {view === "Activity" && <div className="plat-split"><div><h3>Messages</h3>
          {snapshot.messages?.map(m=><p key={m.id}>{m.body} <small>· member {m.author_id}</small></p>)}
          <Editor fields={[{name:"body",label:"Review comment"}]} button="Post comment" submit={async v=>{await mutate({op:"comment",...v});}} /></div>
          <div><h3>Execution events</h3>{snapshot.events?.map(e=><p key={e.version}>{pretty(e.op || e.event_type || "Updated")} · rev {e.version}</p>)}</div></div>}

        {view === "Task & Peer Review" && (
          <>
            {task && <div className="plat-inspect">
              <h3>{task.title}</h3>
              <Link to={"/regulatory?task="+task.id}>Inspect legal evidence for this task ↗</Link>
              {findings.data?.map(f=><div className="plat-source" key={f.id}><a href={f.source_url} target="_blank" rel="noreferrer">{f.source_label}</a><p>{f.note}</p></div>)}
              <Editor key={task.id + ":" + snapshot.version} fields={[
                {name:"title",label:"Title",initial:task.title},
                {name:"status",label:"Status",initial:task.status,options:statuses.map(value=>({value,label:pretty(value)}))},
                {name:"assigned_officer_id",label:"Officer",initial:task.assigned_officer_id ?? "none",options:[
                  {value:"none",label:"Unassigned"}, ...(snapshot.people || []).map(p=>({value:p.id,label:p.display_name + " · " + p.role}))]},
                {name:"estimated_duration",label:"Estimated hours",type:"number",min:1,initial:task.estimated_duration},
                {name:"evidence_note",label:"Evidence note",optional:true},
              ]} reset={false} submit={async v=>{await mutate({op:"update_task",task_id:task.id,task:{...v,assigned_officer_id:v.assigned_officer_id==="none"?null:Number(v.assigned_officer_id)}});}} />
              {!!snapshot.people?.filter(p=>p.id!==user.id).length && <Editor fields={[
                {name:"reviewer_id",label:"Peer reviewer",options:snapshot.people.filter(p=>p.id!==user.id).map(p=>({value:p.id,label:p.display_name}))},
                {name:"body",label:"Review request"},
              ]} button="Request peer review" submit={async v=>{await mutate({op:"request_review",task_id:task.id,...v,reviewer_id:Number(v.reviewer_id)});}} />}
            </div>}
            {snapshot.peer_reviews?.filter(r=>r.reviewer_id===user.id&&!r.responded_at).map(r=><div key={r.id}><h3>Peer review #{r.id}</h3>
              <Editor fields={[{name:"body",label:"Findings"},{name:"recommendation",label:"Recommendation",options:["proceed","request_evidence","escalate"].map(value=>({value,label:pretty(value)}))}]}
                button="Submit peer review" submit={async v=>{await mutate({op:"submit_review",review_id:r.id,...v});}} /></div>)}
          </>
        )}

        {view === "Disclosure Screening" && (
          task ? <DocumentScreening key={"screen:"+task.id} task={task.id} canRecord={["supervisor","compliance","admin"].includes(user.role)} onRecord={findings.reload}/>
               : <p className="plat-empty">Select a task node on the DAG to screen disclosures against RBI clauses.</p>
        )}

        {view === "Evidence Files" && (
          task ? <EvidenceFiles key={task.id} enterprise={enterprise} relation="task" recordId={task.id}/>
               : <p className="plat-empty">Select a task node on the DAG to upload or inspect private evidence files.</p>
        )}
      </Panel>
    ) : null}
      </>;
      return editable
        ? <Tabs label="Workflow view" value={view} onChange={setView}
            items={allTabs.map(v => ({ id: v, label: v, content: v === view ? viewBody : null }))}/>
        : viewBody;
    })()}
  </Page>;
}
