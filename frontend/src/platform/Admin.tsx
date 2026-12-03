import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { call, Page, Panel, pretty, Status, useResource } from "./client";
import { Button, Checkbox, DataTable, Input, Select, Textarea, type Column } from "../components/ui";
import "./admin.css";
import { useThemePalette } from "./themePalette";

type Table = {
  id: string;
  title: string;
  group: string;
  key: string;
  columns: string[];
  searchable: boolean;
  editable: string[];
  count?: number;
};
type RecordData = Record<string, unknown>;
type List = { rows: RecordData[]; total: number; page: number; limit: number };
type Action = "update" | "archive" | "restore" | "delete";
type Detail = { record: RecordData; revision: string; actions: Partial<Record<Action, string>> };
type Sort = { key: string; order: "asc" | "desc" };
const actionLabels: Record<Action, string> = {
  update: "Save edits", archive: "Archive", restore: "Restore", delete: "Delete permanently",
};


function dataCell(key: string, value: unknown): ReactNode {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return <span className="plat-pill">{value ? "Yes" : "No"}</span>;
  if (typeof value === "object") return <pre>{JSON.stringify(value, null, 2)}</pre>;
  if (typeof value === "number" && key !== "version" && (key.endsWith("_at") || key === "share_expires")) {
    return new Date(value * 1000).toLocaleString("en-IN");
  }
  return String(value);
}

function downloadCsv(table: Table, rows: RecordData[]) {
  const esc = (v: unknown) => `"${String(v ?? "").split('"').join('""')}"`;
  const header = table.columns.map(esc).join(",");
  const body = rows.map(r => table.columns.map(c => esc(typeof r[c] === "object" ? JSON.stringify(r[c]) : r[c])).join(",")).join("\n");
  const blob = new Blob([header + "\n" + body], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `creditsetu_${table.id}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function TableAnalytics({ table, rows, total, onPickFilter }: {
  table: Table; rows: RecordData[]; total: number; onPickFilter: (term: string) => void;
}) {
  const pal = useThemePalette();
  const stats = useMemo(() => {
    if (!rows.length) return null;
    const catPriority = ["status", "kind", "decision", "role", "action", "object_type", "sector", "district", "category", "stage", "scheme", "priority", "task_type", "recommendation", "gst_status"];
    const catCol = catPriority.find(c => table.columns.includes(c))
      || table.columns.find(c => c !== table.key && typeof rows[0][c] === "string" && !String(rows[0][c]).includes("T"));

    const numPriority = ["amount", "requested_amount", "principal", "value", "probability", "paid_amount", "monthly_payment", "employee_count", "row_count", "size", "tenure_months"];
    const numCol = numPriority.find(c => table.columns.includes(c) && rows.some(r => Number.isFinite(Number(r[c]))))
      || table.columns.find(c => !c.endsWith("id") && !c.endsWith("_at") && c !== "version" && c !== table.key && rows.some(r => typeof r[c] === "number" || (!Number.isNaN(Number(r[c])) && r[c] !== "" && r[c] !== null)));

    const distMap = new Map<string, { name: string; count: number; sum: number }>();
    if (catCol) {
      for (const r of rows) {
        const label = String(r[catCol] ?? "Other") || "Other";
        const prev = distMap.get(label) || { name: label, count: 0, sum: 0 };
        prev.count += 1;
        prev.sum += numCol ? (Number(r[numCol]) || 0) : 0;
        distMap.set(label, prev);
      }
    }
    const dist = Array.from(distMap.values()).sort((a, b) => b.count - a.count).slice(0, 8);

    const nums: number[] = [];
    const series = rows.slice(0, 24).map((r, idx) => {
      const val = numCol ? Number(r[numCol]) : 0;
      if (numCol && Number.isFinite(val)) nums.push(val);
      const lbl = catCol ? String(r[catCol] ?? `#${idx + 1}`).slice(0, 12) : `#${r[table.key] ?? idx + 1}`;
      return { label: lbl, value: Number.isFinite(val) ? val : 0 };
    }).reverse();

    const numTotal = nums.reduce((a, b) => a + b, 0);
    const numAvg = nums.length ? numTotal / nums.length : 0;
    const sortedNums = [...nums].sort((a, b) => a - b);
    const numMedian = sortedNums.length
      ? (sortedNums.length % 2 === 1 ? sortedNums[(sortedNums.length - 1) / 2] : (sortedNums[sortedNums.length / 2 - 1] + sortedNums[sortedNums.length / 2]) / 2)
      : 0;

    // Fallback timeline when no numeric column exists: group by date/created_at
    const dateCol = ["posted_on", "scheduled_on", "paid_on", "due_on", "effective_on", "created_at"].find(c => table.columns.includes(c));
    const timeMap = new Map<string, number>();
    if (!numCol && dateCol) {
      for (const r of rows) {
        const raw = r[dateCol];
        if (!raw) continue;
        const dStr = typeof raw === "number"
          ? new Date(raw * 1000).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })
          : String(raw).slice(0, 10);
        timeMap.set(dStr, (timeMap.get(dStr) || 0) + 1);
      }
    }
    const timeline = Array.from(timeMap.entries()).map(([label, count]) => ({ label, count })).slice(-14);

    // Group concentration by enterprise_id / actor_id / object_type
    const groupCol = ["enterprise_id", "object_type", "actor_id", "district", "scheme"].find(c => c !== catCol && table.columns.includes(c));
    const groupMap = new Map<string, number>();
    if (groupCol) {
      for (const r of rows) {
        const k = String(r[groupCol] ?? "—");
        groupMap.set(k, (groupMap.get(k) || 0) + 1);
      }
    }
    const topGroups = Array.from(groupMap.entries()).map(([name, count]) => ({ name: groupCol === "enterprise_id" ? `Enterprise #${name}` : name, count }))
      .sort((a, b) => b.count - a.count).slice(0, 6);

    // Completeness % across visible columns
    const totalCells = rows.length * table.columns.length;
    const filledCells = rows.reduce((acc, r) => acc + table.columns.filter(c => r[c] !== null && r[c] !== undefined && r[c] !== "").length, 0);
    const completeness = totalCells ? Math.round((filledCells / totalCells) * 100) : 100;

    return { catCol, numCol, dist, series, timeline, dateCol, topGroups, groupCol, numTotal, numAvg, numMedian, completeness, distinctCats: distMap.size };
  }, [rows, table]);

  if (!stats) return null;

  return (
    <div className="plat-admin-analytics">
      <div className="plat-admin-kpis">
        <div className="plat-kpi"><span>Total in table</span><strong>{total.toLocaleString("en-IN")}</strong></div>
        <div className="plat-kpi"><span>Loaded rows</span><strong>{rows.length}</strong></div>
        <div className="plat-kpi"><span>Completeness</span><strong>{stats.completeness}%</strong></div>
        {stats.catCol && <div className="plat-kpi"><span>Distinct {pretty(stats.catCol)}</span><strong>{stats.distinctCats}</strong></div>}
        {stats.numCol && <div className="plat-kpi"><span>Mean {pretty(stats.numCol)}</span><strong>{stats.numAvg.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</strong></div>}
        {stats.numCol && <div className="plat-kpi"><span>Median {pretty(stats.numCol)}</span><strong>{stats.numMedian.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</strong></div>}
      </div>

      <div className="plat-admin-charts">
        {stats.dist.length > 0 && (
          <div className="plat-admin-chart-card">
            <div className="plat-admin-chart-head">
              <strong>Breakdown by {pretty(stats.catCol!)}</strong>
              <span>Click bar to filter</span>
            </div>
            <ResponsiveContainer width="100%" height={190}>
              <BarChart data={stats.dist} margin={{ top: 8, right: 8, left: -12, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} interval={0} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="count" name="Records" radius={[4, 4, 0, 0]} cursor="pointer"
                  onClick={(d) => d?.name && table.searchable && onPickFilter(String(d.name))}>
                  {stats.dist.map((entry, idx) => <Cell key={entry.name} fill={pal.series[idx % pal.series.length]} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}

        {stats.numCol ? (
          <div className="plat-admin-chart-card">
            <div className="plat-admin-chart-head">
              <strong>{pretty(stats.numCol)} distribution</strong>
              <span>Sum: {stats.numTotal.toLocaleString("en-IN", { maximumFractionDigits: 0 })}</span>
            </div>
            <ResponsiveContainer width="100%" height={190}>
              <AreaChart data={stats.series} margin={{ top: 8, right: 8, left: -4, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Area type="monotone" dataKey="value" name={pretty(stats.numCol)} stroke={pal.chart.cyan} fill={pal.chart.cyan} fillOpacity={0.2} strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : stats.timeline.length > 0 ? (
          <div className="plat-admin-chart-card">
            <div className="plat-admin-chart-head">
              <strong>Activity timeline ({pretty(stats.dateCol!)})</strong>
              <span>Records per period</span>
            </div>
            <ResponsiveContainer width="100%" height={190}>
              <AreaChart data={stats.timeline} margin={{ top: 8, right: 8, left: -12, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Area type="monotone" dataKey="count" name="Events" stroke={pal.chart.indigo} fill={pal.chart.indigo} fillOpacity={0.2} strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : null}

        {stats.topGroups.length > 1 && (
          <div className="plat-admin-chart-card">
            <div className="plat-admin-chart-head">
              <strong>Top {pretty(stats.groupCol!)} concentration</strong>
              <span>Share of loaded rows</span>
            </div>
            <ResponsiveContainer width="100%" height={190}>
              <BarChart data={stats.topGroups} layout="vertical" margin={{ top: 4, right: 12, left: 10, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} />
                <YAxis type="category" dataKey="name" width={100} tick={{ fontSize: 10 }} />
                <Tooltip />
                <Bar dataKey="count" name="Records" fill={pal.chart.success} radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </div>
  );
}

function RecordDrawer({ table, id, onClose, onSaved }: {
  table: Table; id: string; onClose: () => void; onSaved: () => void;
}) {
  const drawer = useRef<HTMLDialogElement>(null);
  const endpoint = "/admin/tables/" + table.id + "/" + encodeURIComponent(id);
  const record = useResource<Detail>(endpoint);
  const [action, setAction] = useState<Action>();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const current = record.data;
  useEffect(() => {
    const dialog = drawer.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || !action) return;
    const form = new FormData(event.currentTarget);
    const changes = action === "update" ? Object.fromEntries(table.editable
      .map(key => [key, String(form.get(key) ?? "")])
      .filter(([key, value]) => value !== String(current.record[key] ?? ""))) : {};
    if (action === "update" && !Object.keys(changes).length) {
      setError("Change at least one field before saving.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await call(endpoint + "/actions", "POST", { action, revision: current.revision, reason, changes });
      onSaved();
      if (action === "delete") {
        onClose();
        return;
      }
      setAction(undefined);
      setReason("");
      setMessage(action === "update" ? "Changes saved and logged." : action === "archive" ? "Archived and logged." : "Restored and logged.");
      record.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={drawer} aria-labelledby="admin-record-title" className="plat-admin-drawer"
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <div className="plat-admin-drawer-head">
      <div><p className="plat-muted">{table.title}</p><h2 id="admin-record-title">Record {id}</h2></div>
      <button onClick={onClose} disabled={busy} autoFocus>Close record</button>
    </div>
    <Status busy={record.busy} error={record.error} />
    {message && <p role="status" className="plat-status">{message}</p>}
    {current && <>
      <div className="plat-admin-actions">
        {Object.keys(current.actions).length ? (Object.keys(current.actions) as Action[]).map(item =>
          <Button key={item} variant={item === action ? "primary" : "secondary"} size="sm" disabled={busy} aria-pressed={item === action}
            onClick={() => { setAction(item); setError(""); setMessage(""); setReason(""); }}>
            {item === "update" ? "Edit allowed fields" : actionLabels[item]}
          </Button>) : <span className="plat-pill">Inspection only</span>}
      </div>
      {action && <form className="plat-admin-action-form" key={current.revision + action} onSubmit={submit}>
        <h3>{actionLabels[action]}</h3>
        <p>{current.actions[action]}</p>
        {action === "update" && <div className="plat-fields">
          {table.editable.map(key => key === "description"
            ? <Textarea key={key} label={pretty(key)} name={key} rows={3} defaultValue={String(current.record[key] ?? "")} />
            : <Input key={key} label={pretty(key)} name={key} defaultValue={String(current.record[key] ?? "")} />)}
        </div>}
        <Textarea label="Reason for this action" required minLength={8} maxLength={500}
          value={reason} rows={2} onChange={event => setReason(event.target.value)} />
        <Status error={error}/>
        <div className="plat-tools">
          <Button type="submit" disabled={busy || reason.trim().length < 8} variant={action === "delete" ? "danger" : "primary"}>
            {busy ? "Working…" : actionLabels[action]}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => { setAction(undefined); setError(""); }}>Cancel</Button>
          {error && <Button variant="secondary" disabled={busy} onClick={() => {
            setAction(undefined); setError(""); setReason(""); record.reload(); onSaved();
          }}>Reload current record</Button>}
        </div>
      </form>}
      <dl className="plat-admin-detail">{Object.entries(current.record).map(([key, value]) =>
        <div key={key}><dt>{pretty(key)}</dt><dd>{dataCell(key, value)}</dd></div>)}</dl>
      {table.id === "review-tasks" || table.id === "workflows"
        ? <Link to="/workflow">Open workflow tools</Link> : null}
    </>}
  </dialog>;
}

function TableBrowser({ table }: { table: Table }) {
  const [query, setQuery] = useState("");
  const [input, setInput] = useState("");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(50);
  const [sort, setSort] = useState<Sort>({ key: table.key, order: "desc" });
  const [hidden, setHidden] = useState<string[]>([]);
  const [open, setOpen] = useState<string>();
  const params = new URLSearchParams({ q: query, page: String(page), limit: String(limit), sort: sort.key, order: sort.order });
  const list = useResource<List>("/admin/tables/" + table.id + "?" + params);
  const displayed = table.columns.filter(key => !hidden.includes(key));
  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / limit));

  type ListRow = Record<string, unknown>;
  const columns: Column<ListRow>[] = [
    ...displayed.map(key => ({ id: key, header: pretty(key), sortable: true, cell: (row: ListRow) => dataCell(key, row[key]) })),
    { id: "__inspect", header: "Inspect", cell: (row: ListRow) =>
      <Button size="sm" variant="secondary" aria-label={"Open record " + String(row[table.key])} onClick={() => setOpen(String(row[table.key]))}>Open</Button> },
  ];

  function sortBy(key: string) {
    setPage(1);
    setSort({ key, order: sort.key === key && sort.order === "asc" ? "desc" : "asc" });
  }

  function afterWrite() {
    if (page > 1 && list.data?.rows.length === 1) setPage(p => p - 1);
    else list.reload();
  }

  return <>
    <Panel title={table.title}>
      {list.data && list.data.rows.length > 0 && (
        <TableAnalytics table={table} rows={list.data.rows} total={list.data.total}
          onPickFilter={(term) => { setInput(term); setQuery(term); setPage(1); }} />
      )}
      <div className="plat-admin-filter">
        <form onSubmit={event => { event.preventDefault(); setQuery(input.trim()); setPage(1); }}>
          <Input label={table.searchable ? "Search table" : "Find exact record ID"} type="search" maxLength={120} value={input} onChange={e => setInput(e.target.value)} />
          <Button type="submit">Search</Button>
          {query && <Button variant="secondary" onClick={() => { setQuery(""); setInput(""); setPage(1); }}>Clear</Button>}
        </form>
        <Select label="Rows per page" value={String(limit)} onChange={e => { setLimit(+e.target.value); setPage(1); }}
          options={[25, 50, 100].map(size => ({ value: String(size), label: String(size) }))} />
        <details className="plat-columns"><summary>Columns</summary>
          <div className="plat-columns__list">{table.columns.map(key => <Checkbox key={key} label={pretty(key)} checked={!hidden.includes(key)} disabled={key === table.key}
            onChange={() => setHidden(values => values.includes(key) ? values.filter(value => value !== key) : [...values, key])} />)}</div>
        </details>
        {list.data && list.data.rows.length > 0 && (
          <Button variant="secondary" onClick={() => downloadCsv(table, list.data!.rows)}>Export CSV</Button>
        )}
      </div>
      <Status error={list.error} busy={list.busy} />
      {list.data && (list.data.rows.length
        ? <div className="plat-admin-table"><DataTable caption={table.title} columns={columns} rows={list.data.rows}
            getRowId={row => String(row[table.key])} sort={{ id: sort.key, descending: sort.order === "desc" }} onSortChange={sortBy} /></div>
        : <p className="plat-empty">{query ? "No records match this search." : "No records have been created for this table."}</p>)}
      <div className="plat-admin-pagination">
        <span aria-live="polite">{list.data ? list.data.total.toLocaleString("en-IN") + " matching records · Page " + page + " of " + pages : ""}</span>
        <Button size="sm" variant="secondary" disabled={page <= 1 || list.busy} onClick={() => setPage(p => p - 1)}>Previous</Button>
        <Button size="sm" variant="secondary" disabled={page >= pages || list.busy} onClick={() => setPage(p => p + 1)}>Next</Button>
      </div>
    </Panel>
    {open && <RecordDrawer key={table.id + ":" + open} table={table} id={open}
      onSaved={afterWrite} onClose={() => setOpen(undefined)} />}
  </>;
}

export default function Admin() {
  const catalogue = useResource<Table[]>("/admin/tables");
  const [selected, setSelected] = useState("enterprises");
  const table = catalogue.data?.find(row => row.id === selected);
  const groups = [...new Set(catalogue.data?.map(row => row.group) || [])];
  const totalRecords = (catalogue.data || []).reduce((acc, row) => acc + (row.count ?? 0), 0);

  return <Page title="Admin data explorer" description="Inspect all 36 platform tables across enterprises with live per-table analytics, CSV export, and audited row controls.">
    <Panel title={`All platform tables (${catalogue.data?.length ?? 36}) · ${totalRecords.toLocaleString("en-IN")} total records`}>
      <Status error={catalogue.error} busy={catalogue.busy}/>
      {table && <div className="plat-tools">
        <Select label="Record table" value={selected} onChange={e => setSelected(e.target.value)}
          options={groups.flatMap(group => (catalogue.data ?? []).filter(row => row.group === group).map(row => ({
            value: row.id, group, label: row.title + (row.count !== undefined ? ` (${row.count})` : ""),
          })))} />
        <Link to="/governance">Governance and staff</Link>
        <Link to="/economy">Public data sources</Link>
      </div>}
      {catalogue.data && (
        <details className="plat-admin-dir-collapse">
          <summary>Browse all {catalogue.data.length} tables by domain</summary>
          <div className="plat-admin-directory">
            {groups.map(group => (
              <div className="plat-admin-dir-group" key={group}>
                <div className="plat-admin-dir-title">{group}</div>
                <div className="plat-admin-dir-chips">
                  {catalogue.data!.filter(row => row.group === group).map(row => (
                    <button
                      key={row.id}
                      type="button"
                      className={"plat-admin-chip" + (row.id === selected ? " active" : "")}
                      onClick={() => setSelected(row.id)}
                    >
                      <span>{row.title}</span>
                      <b>{row.count ?? 0}</b>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </details>
      )}
    </Panel>
    {table && <TableBrowser key={table.id} table={table}/>}
  </Page>;
}
