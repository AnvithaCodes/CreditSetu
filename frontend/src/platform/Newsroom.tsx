import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis, CartesianGrid } from "recharts";
import { call, Editor, Page, Panel, pretty, Status, useResource, GridTable } from "./client";
import { Button, Select, Tabs } from "../components/ui";
import { useThemePalette } from "./themePalette";
import type { User } from "./client";

type Article = { title:string; url:string; date?:string; category?:string; id?:number };
type Feed = { entries:Article[]; retrieved:string|null; url:string };
type Point = { period:string; value:number };
type Dataset = { id:string; title:string; url:string; retrieved:string; sha256:string; points:Point[] };
type Watchlist = { id:number; name:string; keyword:string; category:string };
type Job = { id:number; status:string; started_at:string; finished_at?:string; errors:string[] };
type Source = { name:string; source_url:string; retrieved:string|null; count:number; latest:string|null; freshness:string; review_after_days:number };
type Attempt = { id:string; name:string; ok:boolean; attempted_at:string; error:string|null };
type Health = { sources:Source[]; jobs:Job[]; last_attempt?:{ attempted_at:string|null; sources:Attempt[] } };
const topics = ["all","lending","payments","prudential","compliance","market","other"];
const views = ["Latest updates","Indicator explorer","Watchlists"] as const;
type View = typeof views[number];
const stamp = (s:string|null|undefined) => s ? new Date(s).toLocaleString() : "No saved refresh";
const fixed = (value:number) => value.toLocaleString(undefined,{maximumFractionDigits:2});

const jobLabel:Record<string,string> = {running:"Running",complete:"Completed",partial:"Partly completed",failed:"Failed",interrupted:"Interrupted"};

/** Shows what the latest refresh did, source by source, so a failure never looks like a dead button. */
function RefreshStatus({health,running}:{health?:Health;running:boolean}) {
  const job=health?.jobs?.[0];
  const attempt=health?.last_attempt;
  if(!health) return null;
  if(!job&&!attempt?.sources.length) return <p className="plat-muted">No refresh has been run on this server yet. Use Refresh now to fetch today&apos;s notices.</p>;
  const lastSuccess=health.sources.find(source=>source.name.startsWith("Reserve Bank"))?.retrieved;
  return <section className="plat-refresh-status" aria-live="polite" aria-label="Latest refresh result">
    <p className="plat-muted">
      {running?"A refresh is running. This page updates when it finishes.":job?`Last refresh: ${jobLabel[job.status]??job.status} · started ${stamp(job.started_at)}`:""}
      {" "}· Last successful RBI retrieval: {stamp(lastSuccess)}
    </p>
    {attempt?.sources.length?<ul className="plat-refresh-list">
      {attempt.sources.map(item=><li key={item.id}>
        <b>{item.ok?"Updated":"Not updated"}</b> · {item.name}{item.error?` — ${item.error}`:""}
      </li>)}
    </ul>:null}
    {job&&job.status!=="running"&&job.status!=="complete"&&<p className="plat-muted">
      The saved notices were kept. If the official site refuses requests from this server, try again later or open the notice list on rbi.org.in directly.
    </p>}
  </section>;
}

function Explorer({datasets}:{datasets:Dataset[]}) {
  const [series, setSeries] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const pal = useThemePalette();
  const [year, setYear] = useState("");
  const dataset = datasets.find(row => row.id===series) ?? datasets[0];
  const points = useMemo(() => (dataset?.points ?? []).filter(p => (!from || p.period>=from) && (!to || p.period<=to)),[dataset, from, to]);
  const selected = points.find(p => p.period===year) ?? points[points.length - 1];
  const earlier = selected && points[points.indexOf(selected)-1];
  const missing = points.length>1
    ? Array.from({length:Number(points[points.length - 1]?.period)-Number(points[0].period)+1},(_,i)=>String(Number(points[0].period)+i))
      .filter(y=>!points.some(point=>point.period===y))
    : [];
  return <Panel title="World Bank indicator explorer">
    {dataset ? <>
      <div className="plat-tools">
        <Select label="Series" value={dataset.id} onChange={e=>{setSeries(e.target.value);setYear("");setFrom("");setTo("");}}
          options={datasets.map(row=>({value:row.id,label:row.title}))}/>
        <Select label="From year" value={from} onChange={e=>setFrom(e.target.value)}
          options={[{value:"",label:"Earliest"},...dataset.points.map(p=>({value:p.period,label:p.period}))]}/>
        <Select label="Through year" value={to} onChange={e=>setTo(e.target.value)}
          options={[{value:"",label:"Latest"},...dataset.points.map(p=>({value:p.period,label:p.period}))]}/>
      </div>
      <p className="plat-muted">Annual India observations. Select a chart year or open a row to inspect its source.</p>
      {points.length ? <div className="plat-chart"><ResponsiveContainer>
        <LineChart data={points} onClick={e=>{if(e?.activeLabel)setYear(String(e.activeLabel));}}>
          <CartesianGrid vertical={false} opacity={.3}/><XAxis dataKey="period"/><YAxis unit="%"/>
          <Tooltip formatter={(v:number)=>[fixed(v)+"%",dataset.title]}/>
          <Line type="linear" dataKey="value" name={dataset.title} stroke={pal.chart.indigo} strokeWidth={2.5} dot={{r:3}}/>
        </LineChart>
      </ResponsiveContainer></div> : <p className="plat-empty">No values in this year range.</p>}
      {!!missing.length&&<p className="plat-muted">Missing years: {missing.join(", ")}. The chart connects available observations.</p>}
      {selected&&<div className="plat-source">
        <h3>{selected.period} observation</h3>
        <p><strong>{fixed(selected.value)}%</strong>{earlier&&<> · {fixed(selected.value-earlier.value)} percentage points from {earlier.period}</>}</p>
        <p className="plat-muted">Retrieved {stamp(dataset.retrieved)} · SHA-256 {dataset.sha256?.slice(0,12)}…</p>
        <div className="plat-tools"><a href={dataset.url} target="_blank" rel="noreferrer">Open source response ↗</a>
          {dataset.id==="FP.CPI.TOTL.ZG"&&<Link to={"/planning?observation="+dataset.id+"&period="+selected.period}>
            Review as a planning assumption ↗</Link>}</div>
      </div>}
      <GridTable caption={`${dataset.title}: observations`} headers={["Observation year","Reported value"]} numeric={[1]}
        rows={[...points].reverse().map(point=>({key:point.period,highlight:selected?.period===point.period,cells:[
          <Button key="y" size="sm" variant="ghost" aria-pressed={selected?.period===point.period} onClick={()=>setYear(point.period)}>{point.period}</Button>,
          `${fixed(point.value)}%`]}))}/>
    </> : <p className="plat-empty">No World Bank snapshots have been saved.</p>}
  </Panel>;
}

export default function Newsroom({ user }:{user?:User}) {
  const hasWorkspace=Boolean(user?.id);
  const [view,setView]=useState<View>("Latest updates");
  const feed=useResource<Feed>(view==="Latest updates"||view==="Watchlists"?"/newsroom/feed":null);
  const datasets=useResource<Dataset[]>(view==="Indicator explorer"?"/indicators":null);
  // Bank staff may pull the latest official sources (the API enforces the same rule and a cooldown).
  const canRefresh=["officer","supervisor","compliance","admin"].includes(user?.role??"");
  const health=useResource<Health>(canRefresh?"/newsroom/source-health":null);
  const bookmarks=useResource<Article[]>(hasWorkspace&&(view==="Latest updates"||view==="Watchlists")?"/newsroom/bookmarks":null);
  const lists=useResource<Watchlist[]>(hasWorkspace&&view==="Watchlists"?"/newsroom/watchlists":null);
  const [error,setError]=useState("");
  const [saving,setSaving]=useState(false);
  const [request,setRequest]=useState<Job>();
  const [text,setText]=useState("");
  const [topic,setTopic]=useState("all");
  const [picked,setPicked]=useState<Article>();
  const [savedOnly,setSavedOnly]=useState(false);
  const bookmarkByURL=new Map(bookmarks.data?.map(article=>[article.url,article]));
  const matches=(article:Article)=>article.title.toLocaleLowerCase().includes(text.trim().toLocaleLowerCase())
    && (topic==="all"||article.category===topic);
  const visible=(savedOnly?bookmarks.data:(feed.data?.entries))?.filter(matches)||[];
  const jobs=health.data?.jobs||[];
  const activeJob=request?.status==="running"?request.id:jobs.find(j=>j.status==="running")?.id;

  useEffect(()=>{
    if(!activeJob)return;
    const timeout=window.setTimeout(()=>{health.reload();feed.reload();},2500);
    return ()=>window.clearTimeout(timeout);
  },[activeJob,health.data,health.reload,feed.reload]);
  useEffect(()=>{
    const latest=health.data?.jobs.find(j=>j.id===request?.id);
    if(latest&&latest.status!=="running"){setRequest(undefined);feed.reload();}
  },[health.data,request?.id,feed.reload]);

  async function action(run:()=>Promise<void>) {
    setError("");setSaving(true);
    try{await run();}
    catch(issue){setError(issue instanceof Error?issue.message:"Request failed.");}
    finally{setSaving(false);}
  }
  async function toggleBookmark(article:Article) {
    const previous=bookmarkByURL.get(article.url);
    if(previous)await call("/newsroom/bookmarks/"+previous.id,"DELETE");
    else await call("/newsroom/bookmarks","POST",{source_url:article.url});
    bookmarks.reload();
  }

  return <Page title="Economic newsroom" description="Follow official updates, study the annual indicators and inspect when each source was refreshed.">
    <Status error={error}/>
    <Tabs label="Newsroom pages" value={view} onChange={label=>{setView(label as typeof view);setError("");}}
      items={views.map(label=>({id:label,label,content:label===view?<>
    {view==="Latest updates"&&<div className="plat-split">
      <Panel title={savedOnly?"Bookmarked notices":"RBI notifications"}>
        <div className="plat-tools">
          <Select label="Topic" value={topic} onChange={e=>setTopic(e.target.value)} options={topics.map(t=>({value:t,label:pretty(t)}))}/>
          {hasWorkspace&&<Button size="sm" variant="secondary" onClick={()=>{setSavedOnly(!savedOnly);setTopic("all");}}>{savedOnly?"Show all notices":"Show bookmarks"}</Button>}
          {text&&<Button size="sm" variant="secondary" onClick={()=>setText("")}>Clear watchlist filter ({text})</Button>}
          {canRefresh&&<Button size="sm" disabled={saving||Boolean(activeJob)} onClick={()=>void action(async()=>{
            const job=await call<Job>("/newsroom/refresh","POST");setRequest(job);feed.reload();health.reload();
          })}>{activeJob?"Refreshing…":"Refresh now"}</Button>}
        </div>
        {canRefresh&&<RefreshStatus health={health.data} running={Boolean(activeJob)}/>}
        {!canRefresh&&user?.role==="researcher"&&<p className="plat-muted">The notices are a saved snapshot of the official RBI feed. A bank staff account (officer, supervisor, compliance or administrator) can refresh it to today&apos;s notices.</p>}
        <Status busy={feed.busy||bookmarks.busy} error={feed.error||bookmarks.error}/>
        <p className="plat-muted">Snapshot retrieved {stamp(feed.data?.retrieved)} · {visible.length} matching notices</p>
        <div className="plat-feed">
          {visible.map(article=><button key={article.url} aria-pressed={article.url===picked?.url} onClick={()=>setPicked(article)}>
            {article.title}<small>{article.date||"Date unavailable"}{article.category?" · "+pretty(article.category):""}</small>
          </button>)}
        </div>
        {!visible.length&&!feed.busy&&<p className="plat-empty">No notices match these filters.</p>}
      </Panel>
      <Panel title="Notice details">{picked ? <>
        <h3>{picked.title}</h3><p>{picked.date||"Date unavailable"}</p>
        <div className="plat-tools">
          <a href={picked.url} target="_blank" rel="noreferrer">Open official notice ↗</a>
          {hasWorkspace&&<Button size="sm" variant="secondary" disabled={saving} onClick={()=>void action(()=>toggleBookmark(picked))}>{bookmarkByURL.has(picked.url)?"Remove bookmark":"Bookmark notice"}</Button>}
        </div>
      </> : <p className="plat-empty">Select a notice to inspect its publication and official link.</p>}
      </Panel>
    </div>}
    {view==="Indicator explorer"&&<>
      <Status busy={datasets.busy} error={datasets.error}/>
      <Explorer datasets={datasets.data||[]}/>
    </>}
    {view==="Watchlists"&&<div className="plat-split">
      <Panel title="Saved monitoring filters">
        <Status busy={lists.busy} error={lists.error}/>
        {!hasWorkspace?<p className="plat-empty">{user?"Personal bookmarks and watchlists require an applicant or officer workspace account.":"Sign in to save a personal filter."}</p>:<>
          {!lists.data?.length&&<p className="plat-empty">No saved filters yet.</p>}
          <div className="plat-feed">{(lists.data||[]).map(list=><div className="plat-source" key={list.id}>
            <strong>{list.name}</strong><p>{pretty(list.category)} · {list.keyword||"Any keyword"}</p>
            <div className="plat-tools">
              <Button size="sm" variant="secondary" onClick={()=>{setText(list.keyword);setTopic(list.category);setSavedOnly(false);setView("Latest updates");}}>View matches</Button>
              <Button size="sm" variant="secondary" disabled={saving} onClick={()=>void action(async()=>{await call("/newsroom/watchlists/"+list.id,"DELETE");lists.reload();})}>Remove</Button>
            </div>
          </div>)}</div>
          <Editor fields={[{name:"name",label:"Watchlist name"},{name:"keyword",label:"Keyword",optional:true},
            {name:"category",label:"Topic",initial:"all",options:topics.map(t=>({value:t,label:pretty(t)}))}]}
            button="Save watchlist" submit={async body=>{await call("/newsroom/watchlists","POST",body);lists.reload();}}/>
        </>}
      </Panel>
      <Panel title="Bookmarked notices">
        <Status busy={bookmarks.busy} error={bookmarks.error}/>
        <div className="plat-feed">{bookmarks.data?.map(article=><a key={article.url} href={article.url} target="_blank" rel="noreferrer">
          {article.title}<small>{article.date||"Date unavailable"}</small></a>)}</div>
        {!bookmarks.data?.length&&!bookmarks.busy&&<p className="plat-empty">No bookmarks to show.</p>}
      </Panel>
    </div>}
      </>:null}))}/>
  </Page>;
}

