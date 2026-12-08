import { apiUrl } from "../lib/apiUrl";
import { usePlatformText } from "./usePlatformText";
import { refreshSession } from "../api";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { Button, Checkbox, DataTable, Input, PageHeader, Select, type Column, type TableSort } from "../components/ui";
import { platformEyebrow } from "./navigation";

export const API = "/api/platform";
export type Row = Record<string, unknown> & { id: number };
export type Enterprise = Row & { name: string; district: string; state: string; sector: string };
export type User = { id: number; display_name: string; role: string; email: string };

export function EnterpriseCombobox({
  enterprises,
  value,
  onChange,
  compact = false,
}: {
  enterprises: Enterprise[];
  value: number;
  onChange: (id: number) => void;
  compact?: boolean;
}) {
  const label = usePlatformText();
  const activeEnt = enterprises.find(e => e.id === value);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputId = useId();
  const listId = useId();

  useEffect(() => {
    function onDocClick(ev: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(ev.target as globalThis.Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return enterprises;
    return enterprises.filter(e =>
      [e.id, e.name, e.district, e.sector].some(v => String(v ?? "").toLowerCase().includes(q))
    );
  }, [enterprises, query]);

  return (
    <div className={"plat-combo cs-field" + (compact ? " plat-combo-compact" : "")} ref={boxRef}>
      <label className="cs-field__label" htmlFor={inputId}>
        {label("Enterprise")} ({filtered.length}/{enterprises.length})
      </label>
      <div className="plat-combo-input">
        <input
          id={inputId}
          className="cs-input"
          type="search"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          placeholder={activeEnt ? `${activeEnt.name} (${activeEnt.district})` : "Search enterprise…"}
          value={open ? query : (activeEnt ? `${activeEnt.name} (${activeEnt.district})` : query)}
          onFocus={() => { setQuery(""); setOpen(true); }}
          onChange={e => { setQuery(e.target.value); setOpen(true); }}
        />
      </div>
      {open && (
        <div className="plat-combo-list" role="listbox" id={listId} aria-label={label("Enterprise")}>
          {filtered.length ? filtered.map(ent => (
            <button
              key={ent.id}
              type="button"
              role="option"
              aria-selected={ent.id === value}
              className={ent.id === value ? "selected" : ""}
              onClick={() => {
                onChange(ent.id);
                setQuery("");
                setOpen(false);
              }}
            >
              <strong translate="no">{ent.name}</strong>
              <small>{ent.district} · {ent.sector}</small>
            </button>
          )) : <div className="plat-combo-empty">No matching enterprises</div>}
        </div>
      )}
    </div>
  );
}

const registryChange = "creditsetu-registry-change";
const registryPath = /^\/enterprises(?:\/\d+)?$/;

export async function call<T>(path: string, method = "GET", body?: unknown, base = API): Promise<T> {
  const send = () => fetch(apiUrl(base + path), {
    method,
    credentials: "include",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let response = await send();
  if (response.status === 401 && base === API && await refreshSession()) response = await send();
  if (!response.ok) {
    const info = await response.json().catch(() => ({}));
    const detail = info.detail;
    throw new Error(typeof detail === "string" ? detail : Array.isArray(detail)
      ? detail.map((row: { loc?: string[]; msg: string }) => (row.loc?.slice(-1)[0] || "Input") + ": " + row.msg).join(" · ")
      : "Request failed (" + response.status + ")");
  }
  if (base === API && ["POST", "PUT", "DELETE"].includes(method) && registryPath.test(path)) {
    window.dispatchEvent(new Event(registryChange));
    try { localStorage.setItem(registryChange, String(Date.now())); } catch { /* Same-tab refresh still works. */ }
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}

export function useResource<T>(path: string | null, base = API) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(Boolean(path));
  const [revision, setRevision] = useState(0);
  const currentPath = useRef("");
  const reload = useCallback(() => setRevision(v => v + 1), []);
  useEffect(() => {
    let active = true;
    const key = base + (path ?? "");
    if (currentPath.current !== key || !path || !registryPath.test(path)) setData(undefined);
    currentPath.current = key;
    setError(""); setBusy(Boolean(path));
    if (path) call<T>(path, "GET", undefined, base).then(result => { if (active) setData(result); })
      .catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [path, revision, base]);
  useEffect(() => {
    if (base !== API || !path || !registryPath.test(path)) return;
    const onStorage = (event: StorageEvent) => { if (event.key === registryChange) reload(); };
    window.addEventListener(registryChange, reload);
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", reload);
    return () => {
      window.removeEventListener(registryChange, reload);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", reload);
    };
  }, [path, base, reload]);
  return { data, error, busy, reload };
}

export const money = (value: unknown) => Number(value || 0).toLocaleString("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
export const today = () => new Date().toISOString().slice(0, 10);
export const percent = (n: number) => (n * 100).toFixed(1) + "%";
export const pretty = (s: string) => s.split("_").join(" ").replace(/^./, (c: string) => c.toUpperCase());

export function Status({ error, busy }: { error?: string; busy?: boolean }) {
  const label = usePlatformText();
  return error ? <p role="alert" className="plat-error">{error}</p>
    : busy ? <p role="status" className="plat-status">{label("Loading…")}</p> : null;
}
/** A Platform page: the design-system page header (eyebrow from the navigation group, H1,
 *  one-line subtitle, actions), then the page's sections. The container is the shell's. */
export function Page({ title, description, eyebrow, actions, children }: {
  title: string; description: string; eyebrow?: string; actions?: ReactNode; children: ReactNode;
}) {
  const label = usePlatformText();
  const { pathname } = useLocation();
  const section = eyebrow ?? platformEyebrow(pathname);
  return <>
    <PageHeader eyebrow={section ? label(section) : undefined} title={label(title)} subtitle={label(description)} actions={actions} />
    <div className="plat-sections">{children}</div>
  </>;
}
export function Panel({ title, children }: { title?: string; children: ReactNode }) {
  const label = usePlatformText();
  return <section className="plat-panel">{title && <h2>{label(title)}</h2>}{children}</section>;
}
/** A static table in the design system: header labels plus rows of cells, rendered by
 *  DataTable (caption, keyboard-focusable scroll region, numeric alignment). */
export function GridTable({ caption, headers, rows, numeric = [], literal = [] }: {
  caption: string;
  headers: string[];
  rows: { key: string | number; cells: ReactNode[]; highlight?: boolean }[];
  /** Column indexes holding numbers (right-aligned). */
  numeric?: number[];
  /** Column indexes holding ids, names or hashes (never machine-translated). */
  literal?: number[];
}) {
  const columns: Column<{ key: string | number; cells: ReactNode[]; highlight?: boolean }>[] = headers.map((header, index) => ({
    id: String(index),
    header,
    align: numeric.includes(index) ? "right" : "left",
    literal: literal.includes(index),
    rowHeader: index === 0,
    cell: (row) => row.cells[index],
  }));
  return <DataTable caption={caption} columns={columns} rows={rows} getRowId={(row) => row.key}
    rowClassName={(row) => (row.highlight ? "cs-table__row--highlight" : undefined)} />;
}

export type Field = { name: string; label: string; type?: "number" | "date" | "checkbox" | "text" | "password" | "email"; options?: { value: string | number; label: string }[];
  initial?: string | number | boolean; optional?: boolean; min?: number; max?: number; step?: number };

export function Editor({ fields, submit, button = "Save record", reset = true }: {
  fields: Field[]; submit: (value: Record<string, unknown>) => Promise<void>; button?: string; reset?: boolean;
}) {
  const label = usePlatformText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  async function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const payload: Record<string, unknown> = {};
    for (const f of fields) {
      const value = String(data.get(f.name) ?? "");
      if (f.type === "checkbox") payload[f.name] = data.has(f.name);
      else if (value !== "") payload[f.name] = f.type === "number" ? Number(value) : value;
    }
    setBusy(true); setError(""); setSaved(false);
    try { await submit(payload); if (reset) form.reset(); setSaved(true); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <form onSubmit={handle} className="plat-form">
    <div className="plat-fields">{fields.map(f => f.options
      ? <Select key={f.name} label={label(f.label)} name={f.name} required={!f.optional} defaultValue={String(f.initial ?? "")}
          options={[{ value: "", label: label("Select…") }, ...f.options.map(o => ({ value: String(o.value), label: label(o.label) }))]} />
      : f.type === "checkbox"
        ? <Checkbox key={f.name} label={label(f.label)} name={f.name} defaultChecked={Boolean(f.initial)} />
        : <Input key={f.name} label={label(f.label)} name={f.name} required={!f.optional} type={f.type || "text"} min={f.min} max={f.max}
            step={f.type === "number" ? f.step ?? "any" : undefined} defaultValue={f.initial === undefined ? undefined : String(f.initial)} />)}</div>
    <Status error={error} />
    <div className="plat-form__actions">
      <Button type="submit" disabled={busy}>{busy ? "Working…" : label(button)}</Button>
      {saved && <small role="status">Saved.</small>}
    </div>
  </form>;
}

export function exportRows(name:string,rows:Record<string,unknown>[],columns:string[]) {
  const encode = (value:unknown) => {
    let cell = value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    if (typeof value === "string" && /^[\s\uFEFF]*[=+\-@]/.test(cell)) cell="'"+cell;
    return '"' + cell.split('"').join('""') + '"';
  };
  const csv = [columns,...rows.map(row => columns.map(key=>row[key]))].map(row=>row.map(encode).join(",")).join("\r\n");
  const url=URL.createObjectURL(new Blob(["\uFEFF",csv],{type:"text/csv;charset=utf-8"}));
  const link=document.createElement("a");
  link.href=url;link.download=name+".csv";link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

const literalColumns = new Set(["id", "name", "applicant_name", "reference", "fingerprint", "sha256", "model_version"]);

export function Records({ rows, columns, onSelect, name }: {
  rows: Row[]; columns: string[]; onSelect?: (row: Row) => void; name?:string;
}) {
  const label = usePlatformText();
  const [search,setSearch]=useState("");
  const [sort,setSort]=useState<TableSort|null>(null);
  const [page,setPage]=useState(0);
  const [hidden,setHidden]=useState<string[]>([]);
  const visible=columns.filter(key=>!hidden.includes(key));
  const filtered=rows.filter(row=>visible.some(key=>String(display(row[key], key)).toLowerCase().includes(search.toLowerCase())));
  if (sort) filtered.sort((a,b)=>{
    const left=a[sort.id],right=b[sort.id];
    const order=typeof left==="number"&&typeof right==="number" ? left-right :
      String(left??"").localeCompare(String(right??""),undefined,{numeric:true});
    return sort.descending?-order:order;
  });
  if (!rows.length) return <p className="plat-empty">{label("No records yet.")}</p>;
  const limit=10,totalPages=Math.max(1,Math.ceil(filtered.length/limit)),current=Math.min(page,totalPages-1);
  const tableColumns: Column<Row>[] = [
    ...visible.map(key => ({ id: key, header: label(pretty(key)), sortable: true, literal: literalColumns.has(key), cell: (row: Row) => display(row[key], key) })),
    ...(onSelect ? [{ id: "__open", header: label("Details"), cell: (row: Row) =>
      <Button size="sm" variant="secondary" onClick={() => onSelect(row)}>{label("Open")}</Button> }] : []),
  ];
  return <div className="plat-records">
    <div className="plat-tools plat-table-toolbar">
      <Input label={label("Search records")} type="search" value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}} />
      <details className="plat-columns"><summary>{label("Columns")}</summary>
        <div className="plat-columns__list">{columns.map(key=><Checkbox key={key} label={label(pretty(key))} checked={!hidden.includes(key)}
          disabled={visible.length===1&&visible.includes(key)}
          onChange={e=>setHidden(e.target.checked?hidden.filter(column=>column!==key):[...hidden,key])}/>)}</div>
      </details>
      {name && <Button variant="secondary" onClick={()=>exportRows(name,filtered,visible)}>Export CSV</Button>}
    </div>
    <DataTable caption={label(name ? pretty(name) : "Records")} columns={tableColumns} rows={filtered.slice(current*limit,(current+1)*limit)}
      getRowId={row => row.id} sort={sort}
      onSortChange={id => setSort(previous => ({ id, descending: previous?.id === id ? !previous.descending : false }))} />
    <div className="plat-tools plat-paging"><small>{filtered.length} matching records · page {current+1} of {totalPages}</small>
      {totalPages>1&&<><Button size="sm" variant="secondary" disabled={current===0} onClick={()=>setPage(current-1)}>← Previous</Button>
        <Button size="sm" variant="secondary" disabled={current+1>=totalPages} onClick={()=>setPage(current+1)}>Next →</Button></>}</div>
  </div>;
}
function display(value: unknown, key = ""): ReactNode {
  if (value === null || value === undefined || value === "") return "—";
  // Timestamps arrive as Unix seconds (registry records); show them as a local date and time.
  if (key.endsWith("_at") && typeof value === "number" && Number.isFinite(value)) {
    const when = new Date(value > 1e12 ? value : value * 1000);
    return when.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string" && value.length>160) return value.slice(0,157)+"…";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
