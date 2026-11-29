import { useTranslation } from "react-i18next";
import { LANGUAGES } from "../i18n";
import { CardListen } from "../components/applicant/CardListen";
import { RegulatoryMic } from "../components/assistant/RegulatoryMic";
import { usePlatformText } from "./usePlatformText";
import { lazy, Suspense, useState } from "react";
import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { call, Editor, Page, Status, today, useResource } from "./client";
import type { User } from "./client";
import "./regulatory-chat.css";

const EvidenceGraph = lazy(() => import("./EvidenceGraph"));
const BASE = "/legal/chat";
const prompts = [
  "What cooling-off period applies to a digital loan?",
  "What borrower data requires explicit consent?",
  "What must commercial banks disclose in the Key Facts Statement?",
];
type Source = {
  id: string; title: string; authority: string; status: string; published: string;
  end: string | null; url: string; sha256: string; scope: string | null; series: string | null;
};
type Document = Source & { count: number };
type Clause = Source & { label: string; text: string; page?: number; effective?: string };
type Graph = {
  nodes: { id: string; label: string; type: string }[];
  edges: { source: string; target: string; relation: string; evidence: string }[];
};
type Answer = {
  mode: string; evidence: Clause[]; graph: Graph; as_of: string; coverage: string;
  trace: { stage: string; detail: string }[];
  statements: { sentence: string; citation: string; quote: string }[];
  provider_status: string;
};
type Turn = { id?: number; question: string; answer: Answer; conversation_id?: number | null };
type Thread = { id: number; title: string; turn_count: number };
type History = Thread & { turns: Turn[] };
type Diff = {
  earlier: Source; later: Source; count: number; method: string;
  changes: { anchor: string; label: string; diff: { kind: string; text: string }[] }[];
};
type Provider = { provider_configured: boolean; model: string | null };
const providerState: Record<string, string> = {
  generated: "Gemini returned a draft with exact source excerpts.",
  success: "Gemini returned a draft with exact source excerpts.",
  quota: "Gemini quota was unavailable. Ranked sources are available below.",
  insufficient_support: "The draft failed the citation check. Review the ranked sources below.",
  public_confirmation_required: "Gemini drafting requires sign-in and confirmation that the question is public.",
  unavailable: "Gemini was temporarily unavailable. Ranked sources are available below.",
  configuration_error: "Gemini could not use the configured key or model. Ranked sources are available below.",
  not_configured: "Gemini is unconfigured. Ranked sources are available below.",
};

function SourceRegistry({ documents }: { documents: Document[] }) {
  const [query, setQuery] = useState("");
  const entries = [...documents].sort((a, b) => b.published.localeCompare(a.published))
    .filter(doc => (doc.title + " " + doc.authority).toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="reg-panel">
    <header><h2>Official source library</h2><p>Browse the indexed editions and open their original publications.</p></header>
    <div className="reg-corpus-summary" aria-label="Indexed corpus coverage">
      <div><strong>{documents.length}</strong><span>Published editions</span></div>
      <div><strong>{documents.reduce((count, entry) => count + entry.count, 0)}</strong><span>Indexed passages across editions</span></div>
      <div><strong>{new Set(documents.map(entry => entry.authority)).size}</strong><span>Authorities</span></div>
    </div>
    <p className="reg-meta">Commercial-bank directions have an indexing gap from 28 November 2025 to 31 March 2026. <a href="https://www.rbi.org.in/Scripts/NotificationPreVersion.aspx?Id=13156&amp;Histid=19" target="_blank" rel="noreferrer">Official archive ↗</a></p>
    <label>Filter sources<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Title or authority"/></label>
    {entries.length === 0 && <p className="plat-empty">No matching indexed editions.</p>}
    <div className="reg-registry">{entries.map(doc => <article key={doc.id}>
      <span className="reg-meta">{doc.authority} · {doc.status} · {doc.published}</span>
      <h3>{doc.title}</h3><p>{doc.scope}</p>
      <details><summary>Snapshot provenance</summary>
        <p className="reg-meta">SHA-256 <code>{doc.sha256}</code></p>
        {doc.end && <p className="reg-meta">Indexed until {doc.end} exclusive</p>}
      </details>
      <a href={doc.url} target="_blank" rel="noreferrer">Original publication ↗</a>
      <span className="reg-meta"> · {doc.count} passages</span>
    </article>)}</div>
  </section>;
}

function Compare({ documents }: { documents: Document[] }) {
  const label=usePlatformText();
  const editions = documents.filter(doc => doc.series === "rbi-commercial-digital-lending")
    .sort((a, b) => a.published.localeCompare(b.published));
  const [earlier, setEarlier] = useState("");
  const [later, setLater] = useState("");
  const [request, setRequest] = useState<string | null>(null);
  const result = useResource<Diff>(request);
  const from = earlier || editions[0]?.id || "";
  const to = later || editions[editions.length - 1]?.id || "";
  const options = editions.map(doc => <option key={doc.id} value={doc.id}>{doc.published}</option>);
  return <section className="reg-panel">
    <header><h2>{label("Compare editions")}</h2><p>Inspect textual changes in the commercial-bank digital lending chapter by clause locator.</p></header>
    <form className="reg-filters" onSubmit={event => {
      event.preventDefault();
      const current = new URLSearchParams({ earlier: from, later: to });
      setRequest(BASE + "/compare?" + current.toString());
    }}>
      <label>Earlier edition<select value={from} onChange={event => setEarlier(event.target.value)}>{options}</select></label>
      <label>Later edition<select value={to} onChange={event => setLater(event.target.value)}>{options}</select></label>
      <button className="plat-primary" disabled={!from || !to || from === to || result.busy}>Compare passages</button>
    </form>
    <Status error={result.error} busy={result.busy}/>
    {result.data && <div className="reg-compare">
      <div className="reg-inline"><a href={result.data.earlier.url} target="_blank" rel="noreferrer">Earlier original ↗</a>
        <a href={result.data.later.url} target="_blank" rel="noreferrer">Later original ↗</a></div>
      <p><strong>{result.data.count} changed locators</strong>{result.data.count > 50 ? " · Showing the first 50." : ""}</p>
      <p className="reg-meta">{result.data.method}</p>
      {result.data.count === 0 && <p>No text changes were found at the indexed clause locators.</p>}
      {result.data.count > 0 && <p className="reg-meta"><del>Removed text</del> · <ins>Added text</ins></p>}
      {result.data.changes.map(change => <details key={change.anchor}><summary>{change.label}</summary>
        <p>{change.diff.map((part, index) => <span key={index}>
          {part.kind === "added" ? <ins>{part.text}</ins> : part.kind === "removed" ? <del>{part.text}</del> : part.text}{" "}
        </span>)}</p>
      </details>)}
    </div>}
  </section>;
}

function Citation({ clause, quote, task }: { clause: Clause; quote: string; task: number }) {
  const offset = quote ? clause.text.indexOf(quote) : -1;
  const original = clause.page && /\.pdf$/i.test(clause.url) ? clause.url + "#page=" + clause.page : clause.url;
  const [attached, setAttached] = useState(false);
  const [preview, setPreview] = useState(false);
  return <article className="reg-citation">
    <span className="reg-meta">{clause.authority} · {clause.status}</span>
    <h3>{clause.label}</h3><p>{clause.title}</p>
    <p className="reg-meta">Published {clause.published}
      {clause.effective && clause.effective !== clause.published ? " · Effective " + clause.effective : ""}
      {clause.page ? " · PDF page " + clause.page : ""}</p>
    <blockquote>{offset < 0 ? clause.text : <>
      {clause.text.slice(0, offset)}<mark>{quote}</mark>{clause.text.slice(offset + quote.length)}
    </>}</blockquote>
    {clause.scope && <p className="reg-meta">{clause.scope}</p>}
    <div className="reg-inline"><a href={original} target="_blank" rel="noreferrer">Open original ↗</a>
      {original !== clause.url && <button type="button" aria-expanded={preview} onClick={() => setPreview(!preview)}>{preview ? "Close PDF preview" : "Preview original PDF"}</button>}
    </div>
    {preview && <iframe className="reg-pdf" src={original} title={clause.label + " original publication"} loading="lazy"/>}
    <details><summary>Snapshot fingerprint</summary><code>{clause.sha256}</code></details>
    {task > 0 && <><Editor fields={[{name:"note", label:"Compliance finding (10 characters minimum)"}]}
      button="Attach source to review" submit={async values => {
        await call("/workflow-tasks/" + task + "/findings", "POST", {...values, clause_id: clause.id});
        setAttached(true);
      }}/>
      {attached && <p role="status">Finding attached.</p>}
      <Link to="/workflow">Return to review workflow ↗</Link>
    </>}
  </article>;
}

function AnswerCard({ answer, task }: { answer: Answer; task: number }) {
  const [selected, setSelected] = useState({ id: "", quote: "" });
  const [graphVisible, setGraphVisible] = useState(false);
  const [showTopics, setShowTopics] = useState(true);
  const clause = answer.evidence.find(entry => entry.id === selected.id) || answer.evidence[0];
  const names = new Map(answer.graph.nodes.map(node => [node.id, node.label]));
  const graph = showTopics ? answer.graph : {
    nodes: answer.graph.nodes.filter(node => node.type === "clause"),
    edges: answer.graph.edges.filter(edge => edge.relation !== "topic match"),
  };
  function focus(id: string, quote = "") {
    setSelected({ id, quote });
  }
  return <article className="reg-answer">
    <div className="reg-inline"><strong>{answer.mode === "grounded-draft" ? "Evidence draft" : "Ranked evidence"}</strong>
      <span className="reg-meta">As of {answer.as_of} · {answer.evidence.length} citations</span></div>
    <p className="reg-meta">{answer.coverage}</p>
    {providerState[answer.provider_status] && <p className="reg-meta">{providerState[answer.provider_status]}</p>}
    {answer.statements.map((entry, index) => <p key={index}>{entry.sentence}{" "}
      <button type="button" className="reg-cite-link" onClick={() => focus(entry.citation, entry.quote)}>
        {names.get(entry.citation) || "Citation"} ↗
      </button></p>)}
    {clause && <>
      <div className="reg-passage-grid"><div className="reg-passage-list" aria-label="Ranked sources">{answer.evidence.map((entry, index) =>
        <button type="button" key={entry.id} aria-pressed={clause.id === entry.id} onClick={() => focus(entry.id)}>
          <strong>{index + 1}. {entry.label}</strong><small>{entry.title}</small>
        </button>)}</div>
        <Citation key={clause.id} clause={clause} quote={selected.quote} task={task}/>
      </div>
      <details className="reg-evidence-details" onToggle={event => setGraphVisible(event.currentTarget.open)}>
        <summary>Evidence network · {answer.graph.edges.length} links</summary>
        {graphVisible && <>
          <label className="reg-check"><input type="checkbox" checked={showTopics} onChange={event => setShowTopics(event.target.checked)}/> Show topic matches</label>
          {graph.edges.length ? <Suspense fallback={<Status busy/>}><EvidenceGraph graph={graph} onSelect={focus}/></Suspense>
            : <p className="reg-meta">No explicit cross-references among these passages.</p>}
          {graph.edges.length > 0 && <ul className="reg-relationships">{graph.edges.map((edge, index) => <li key={index}>
            <button className="reg-cite-link" onClick={() => focus(edge.source)}>{names.get(edge.source)}</button>
            {" → "}{names.get(edge.target)} · {edge.relation} <q>{edge.evidence}</q>
          </li>)}</ul>}
        </>}
      </details>
    </>}
    <details className="reg-evidence-details"><summary>Retrieval trace</summary>
      <ol className="reg-trace">{answer.trace.map((step, index) => <li key={index}><strong>{step.stage}</strong><span>{step.detail}</span></li>)}</ol>
    </details>
  </article>;
}

export default function Regulatory({embedded=false,voiceActive=true}:{embedded?:boolean;voiceActive?:boolean}) {
  const label=usePlatformText();
  const {i18n}=useTranslation();
  const [params] = useSearchParams();
  const task = Number(params.get("task"));
  const [section, setSection] = useState<"chat" | "sources" | "compare">("chat");
  const auth = useResource<User>("/auth/me");
  const canSaveHistory = Boolean(auth.data?.id);
  const docs = useResource<Document[]>(BASE + "/documents");
  const provider = useResource<Provider>(BASE + "/status");
  const [active, setActive] = useState<number | null>(null);
  const threads = useResource<Thread[]>(canSaveHistory ? BASE + "/conversations" : null);
  const history = useResource<History>(canSaveHistory && active ? BASE + "/conversations/" + active : null);
  const [localTurns, setLocalTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [date, setDate] = useState(today);
  const [authority, setAuthority] = useState("");
  const [document, setDocument] = useState("");
  const [draft, setDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState("");
  const persisted = history.data?.id === active ? history.data?.turns || [] : [];
  const turns = [...persisted, ...localTurns.filter(turn => !persisted.some(one => one.id !== undefined && one.id === turn.id))];
  const availableDocs = [...(docs.data || [])].filter(doc => !authority || authority === doc.authority).sort((a, b) => b.published.localeCompare(a.published));

  function openThread(id: number | null) {
    setActive(id); setLocalTurns([]); setError(""); setConfirmRemove(false); setSection("chat");
  }

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const clean = question.trim();
    if (clean.length < 8) return;
    setBusy(true); setError("");
    try {
      const response = await call<Turn>(BASE + "/ask", "POST", {
        question: clean, as_of: date, authority: authority || null, document: document || null,
        conversation_id: active, generate: embedded || draft, public_question: !embedded && draft,
        language: embedded ? LANGUAGES.find(locale=>locale.code===i18n.language)?.code ?? "en" : "en",
      });
      setLocalTurns(previous => [...previous, response]);
      setQuestion(""); setDraft(false);
      if (response.conversation_id) {
        setActive(response.conversation_id);
        threads.reload();
      }
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!active) return;
    setBusy(true); setError("");
    try {
      await call(BASE + "/conversations/" + active, "DELETE");
      openThread(null); threads.reload();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  const content = <>
    <div className="reg-nav" aria-label="Regulatory intelligence sections">
      <button type="button" aria-pressed={section === "chat"} onClick={() => setSection("chat")}>Regulatory chat</button>
      <button type="button" aria-pressed={section === "sources"} onClick={() => setSection("sources")}>{label("Source library")}</button>
      <button type="button" aria-pressed={section === "compare"} onClick={() => setSection("compare")}>{label("Compare editions")}</button>
    </div>
    {section !== "chat" && <Status error={docs.error} busy={docs.busy}/>}
    {section === "sources" && docs.data && <SourceRegistry documents={docs.data}/>}
    {section === "compare" && docs.data && <Compare documents={docs.data}/>}
    {section === "chat" && <div className="reg-layout">
      <aside className="reg-panel reg-history">
        <h2>Conversations</h2>
        <button type="button" disabled={busy} onClick={() => openThread(null)}>＋ New conversation</button>
        {!canSaveHistory && <p className="reg-meta">{auth.data ? "Questions stay in this session view for research accounts." : "Guest questions stay in this view. Sign in to save your history."}</p>}
        {canSaveHistory && <Status error={threads.error} busy={threads.busy}/>}
        <div className="reg-thread-list">
          {threads.data?.map(thread => <button type="button" key={thread.id} disabled={busy}
            aria-pressed={thread.id === active} onClick={() => openThread(thread.id)}>
            {thread.title}<small>{thread.turn_count} {thread.turn_count === 1 ? "question" : "questions"}</small>
          </button>)}
        </div>
        {active !== null && (confirmRemove ? <div className="reg-confirm">
          <p>Delete this conversation and its saved answers?</p>
          <button type="button" disabled={busy} onClick={remove}>Delete</button>
          <button type="button" disabled={busy} onClick={() => setConfirmRemove(false)}>Cancel</button>
        </div> : <button type="button" disabled={busy} onClick={() => setConfirmRemove(true)}>Delete conversation</button>)}
      </aside>
      <section className="reg-panel reg-chat">
        <header><div className="reg-inline"><h2>Ask a regulatory question</h2>
          <span className="reg-tag">{provider.data?.provider_configured ? (embedded ? provider.data.model : "Gemini optional") : "Local evidence retrieval"}</span></div>
          <p>Search official clauses by keyword and semantic similarity, inspect cross-references, and check which edition applies to your selected date.</p>
        </header>
        {embedded && <p className="reg-meta">Gemini drafts answers from retrieved public sources. Your question and account details stay in CreditSetu.</p>}
        <Status error={history.error} busy={history.busy && turns.length === 0}/>
        {!turns.length && <div className="reg-prompts">{prompts.map(prompt => <button type="button" key={prompt}
          disabled={busy} onClick={() => setQuestion(prompt)}>{prompt}</button>)}</div>}
        <div className="reg-transcript" aria-live="polite">{turns.map((turn, index) => <div key={turn.id ?? "guest-" + index}>
          <p className="reg-question">{turn.question}</p>
          <AnswerCard answer={turn.answer} task={task}/>
          {embedded && voiceActive && (turn.answer.statements.length>0 || turn.answer.evidence.length>0) &&
            <CardListen id={"reg-answer-"+(turn.id ?? index)} text={turn.answer.statements.length
              ? turn.answer.statements.map(item=>item.sentence).join(" ")
              : turn.answer.evidence[0]?.text.slice(0,900) ?? ""}/>}
        </div>)}</div>
        <Status error={error} busy={busy}/>
        <form className="reg-composer" onSubmit={ask}>
          <div className="reg-composer-row">
            <textarea aria-label={label("Your question")} value={question} onChange={event => setQuestion(event.target.value)}
              onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && question.trim().length >= 8 && !busy) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }}
              placeholder={label("Your question")} minLength={8} maxLength={500} rows={2} required/>
            <button className="plat-primary" disabled={busy || question.trim().length < 8}>{busy ? label("Loading…") : label("Find evidence")}</button>
          </div>
          {embedded && <RegulatoryMic onTranscript={setQuestion} disabled={busy} active={voiceActive}/>}
          <details className="reg-filters-details">
            <summary>Filters (As-of date: {date}{authority ? ` · ${authority}` : ""}{document ? " · 1 edition" : ""})</summary>
            <div className="reg-filters" style={{ marginTop: 8 }}>
              <label>As-of date<input required type="date" value={date} onChange={event => setDate(event.target.value)}/></label>
              <label>Authority<select value={authority} onChange={event => { setAuthority(event.target.value); setDocument(""); }}>
                <option value="">All authorities</option>{[...new Set((docs.data || []).map(doc => doc.authority))].map(name => <option key={name}>{name}</option>)}
              </select></label>
              <label>Edition<select value={document} onChange={event => {
                const edition = availableDocs.find(doc => doc.id === event.target.value);
                setDocument(event.target.value);
                if (edition && (date < edition.published || (edition.end && date >= edition.end))) setDate(edition.published);
              }}>
                <option value="">Applicable indexed editions</option>
                {availableDocs.map(doc => <option key={doc.id} value={doc.id}>{doc.title}</option>)}
              </select></label>
            </div>
          </details>
          {!embedded && provider.data?.provider_configured && auth.data && <label className="reg-check">
            <input type="checkbox" checked={draft} onChange={event => setDraft(event.target.checked)}/>
            Request a Gemini draft ({provider.data.model}). My question contains only public information.
          </label>}
        </form>
      </section>
    </div>}
  </>;
  return embedded ? content : <Page title="Regulatory intelligence" description="Ask questions about official publications, follow dated citations, and inspect exactly how the source evidence was selected.">{content}</Page>;
}
