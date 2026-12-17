import { useState } from "react";
import { call, GridTable, Panel, Status, useResource } from "./client";
import { Button, Input, Select, Textarea } from "../components/ui";

/*
 * Import centre. CSV is the dependable route; PDF and Word files are read for their embedded text
 * and tables only, turned into CSV, and shown for correction. Nothing is saved until the whole file
 * previews cleanly and the person confirms.
 */

type Problem = { line: number; record_type: string; problems: string[]; detail: string };
type Result = {
  preview: boolean; accepted: number; counts: Record<string, number>; errors: Problem[];
  sha256: string; rows: { line: number; record_type: string; summary: string }[]; batch_id?: number;
};
type Extracted = { kind: string; sha256: string; csv_text: string; rows_found: number; text_preview: string; note: string };
type Templates = { record_types: { type: string; columns: string[]; csv: string }[]; notes: string[] };

const KINDS = [
  { value: "", label: "Several kinds (the file has a record_type column)" },
  { value: "transactions", label: "Transactions" }, { value: "accounts", label: "Accounts" },
  { value: "invoices", label: "Invoices (money owed to you)" }, { value: "payables", label: "Payables (money you owe suppliers)" },
  { value: "debts", label: "Debts and loans taken" }, { value: "assets", label: "Assets" },
];
const SAMPLES = [
  ["creditsetu_sample_bundle.csv", "Sample CSV with every record type"],
  ["sample_invoices.pdf", "Sample PDF: invoices table"],
  ["sample_assets.docx", "Sample Word file: asset table"],
];
const MAX_TEXT = 150000, MAX_FILE = 2000000;

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}

function toBase64(buffer: ArrayBuffer) {
  let binary = ""; const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export default function ImportCentre({ enterprise, defaultKind = "", onDone }: { enterprise: number; defaultKind?: string; onDone: () => void }) {
  const base = "/enterprises/" + enterprise;
  const [kind, setKind] = useState(KINDS.some(k => k.value === defaultKind) ? defaultKind : "");
  const [csv, setCsv] = useState("");
  const [source, setSource] = useState("");
  const [extracted, setExtracted] = useState<Extracted>();
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const templates = useResource<Templates>("/import/templates");

  const reset = () => { setResult(undefined); setSaved(""); setError(""); };
  async function pick(file: File | undefined) {
    if (!file) return;
    reset(); setExtracted(undefined); setSource(file.name);
    const name = file.name.toLowerCase();
    try {
      if (name.endsWith(".pdf") || name.endsWith(".docx")) {
        if (file.size > MAX_FILE) { setError("Files up to 2 MB are supported."); return; }
        setBusy(true);
        const out = await call<Extracted>(base + "/import/extract", "POST", { filename: file.name, content_base64: toBase64(await file.arrayBuffer()) });
        setExtracted(out); setCsv(out.csv_text);
      } else if (file.size <= MAX_TEXT) setCsv(await file.text());
      else setError("This CSV is larger than 150 KB. Split it into smaller files.");
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function run(commit: boolean) {
    setBusy(true); setError(""); setSaved("");
    try {
      const out = await call<Result>(base + "/import", "POST", { csv_text: csv, record_type: kind || undefined, preview: !commit });
      setResult(out);
      if (commit) {
        setSaved("Saved " + out.accepted + " record" + (out.accepted === 1 ? "" : "s") + ". Source fingerprint (SHA-256): " + out.sha256 + ". Attach the original file under Files if your lender will ask for it.");
        setCsv(""); setSource(""); setExtracted(undefined); onDone();
      }
    } catch (e) { setError((e as Error).message); setResult(undefined); } finally { setBusy(false); }
  }
  const clean = !!result && result.errors.length === 0 && result.accepted > 0 && result.preview;
  const counts = result ? Object.entries(result.counts).map(([k, v]) => v + " " + k).join(", ") : "";

  return <Panel title="Import centre"><div className="plat-import">
    <p>Bring records in from a file instead of typing them. <strong>CSV is the most reliable.</strong> PDF and Word files are read for their text and tables only. You correct what was read, preview it, and only then save. Scanned pages are not read.</p>
    <details><summary>Templates and sample files</summary>
      <div className="plat-tools" style={{ flexWrap: "wrap" }}>
        {templates.data?.record_types.map(t => <Button key={t.type} size="sm" variant="secondary" onClick={() => download("template_" + t.type + ".csv", t.csv + "\n")}>Template: {t.type}</Button>)}
      </div>
      <ul>{templates.data?.notes.map(n => <li key={n}>{n}</li>)}</ul>
      <p>Fictional demonstration files:</p>
      <ul>{SAMPLES.map(([file, label]) => <li key={file}><a href={import.meta.env.BASE_URL + "import-samples/" + file} download>{label}</a></li>)}</ul>
    </details>
    <Select label="What does this file hold?" value={kind} onChange={e => { setKind(e.target.value); reset(); }} options={KINDS}/>
    <Input label="File (.csv, .pdf or .docx)" type="file" accept=".csv,.txt,text/csv,.pdf,.docx" onChange={e => void pick(e.currentTarget.files?.[0])}/>
    {extracted && <p role="status" className="plat-muted">Read {extracted.rows_found} row{extracted.rows_found === 1 ? "" : "s"} from {source}. {extracted.note} Source fingerprint (SHA-256): {extracted.sha256}.</p>}
    <Textarea label="Rows to import (CSV; the first line holds the column names)" rows={8} value={csv} onChange={e => { setCsv(e.target.value); reset(); }}/>
    <Status error={error} busy={busy}/>
    <div className="plat-tools">
      <Button variant="secondary" disabled={busy || csv.trim().length < 10} onClick={() => void run(false)}>Preview import</Button>
      <Button disabled={busy || !clean} onClick={() => void run(true)}>Save {clean ? result!.accepted + " record" + (result!.accepted === 1 ? "" : "s") : "records"}</Button>
    </div>
    {saved && <p role="status" className="plat-notice">{saved}</p>}
    {result?.preview && <>
      <p role="status">{result.errors.length ? result.errors.length + " row" + (result.errors.length === 1 ? "" : "s") + " need attention. Nothing is saved until every row is valid." : "Ready to save: " + counts + "."}</p>
      {result.errors.length > 0 && <GridTable caption="Rows that need attention" headers={["Line", "Record", "What to fix"]} numeric={[0]}
        rows={result.errors.map(e => ({ key: e.line + e.record_type, cells: [e.line, e.record_type || "unknown", e.problems.join(" · ")] }))}/>}
      {result.rows.length > 0 && <GridTable caption="Rows that will be saved" headers={["Line", "Record", "Summary"]} numeric={[0]}
        rows={result.rows.map(r => ({ key: r.line, cells: [r.line, r.record_type, r.summary] }))}/>}
    </>}
    {result?.preview && result.accepted > result.rows.length && <p className="plat-muted">Showing the first {result.rows.length} of {result.accepted} rows.</p>}
  </div></Panel>;
}
