import { formatFeature, type Decision } from "../api";

/* ------------------------------------------------------------------------------------------
 * Officer console helpers (slice 18): reason templates, saved queue views, the deferred
 * (undoable) action queue, the virtual-row window and the "why the decisions differ" line.
 * Pure functions; the pages wire them up.
 * ---------------------------------------------------------------------------------------- */

export type OfficerAction = "approve" | "decline" | "escalate";

export const ACTION_LABEL: Record<OfficerAction, string> = {
  approve: "Approve",
  decline: "Decline",
  escalate: "Escalate",
};

/** The decision an action writes (escalate writes a note and leaves the decision alone). */
export const ACTION_DECISION: Record<OfficerAction, Decision | null> = {
  approve: "APPROVE",
  decline: "REJECT",
  escalate: null,
};

/**
 * Every officer action needs a reason; these are the templates (stored verbatim in the
 * audit log). They describe what the officer checked, never a promise to the applicant.
 */
export const REASON_TEMPLATES: Record<OfficerAction, string[]> = {
  approve: [
    "Income and repayment history verified against the submitted statements",
    "Borderline score; manual checks of cash flow and vintage pass policy",
    "Existing customer with a clean repayment record on earlier loans",
  ],
  decline: [
    "Repayment capacity below policy after manual review",
    "Submitted inputs could not be verified against the data sources",
    "Requested amount too high for the verified monthly cash flow",
  ],
  escalate: [
    "Needs senior review: conflicting signals in the inputs",
    "Possible data-quality issue in the connected sources",
    "Amount above my approval limit",
  ],
};

// --- saved queue views ------------------------------------------------------------------------
export type QueueFilter = "ALL" | Decision;

export interface SavedView {
  name: string;
  filter: QueueFilter;
  query: string;
}

export const VIEWS_KEY = "creditsetu-queue-views";
export const MAX_VIEWS = 8;
const FILTERS: QueueFilter[] = ["ALL", "APPROVE", "REFER", "REJECT"];

export function loadViews(storage: Pick<Storage, "getItem"> | null = safeStorage()): SavedView[] {
  try {
    const raw = JSON.parse(storage?.getItem(VIEWS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (v): v is SavedView =>
          !!v && typeof v.name === "string" && v.name.trim() !== "" && FILTERS.includes(v.filter) && typeof v.query === "string",
      )
      .slice(0, MAX_VIEWS);
  } catch {
    return [];
  }
}

/** Add or replace (same name, case-insensitive) a view; newest first, at most MAX_VIEWS. */
export function upsertView(views: SavedView[], view: SavedView): SavedView[] {
  const name = view.name.trim().slice(0, 40);
  if (!name) return views;
  const rest = views.filter((v) => v.name.toLowerCase() !== name.toLowerCase());
  return [{ ...view, name }, ...rest].slice(0, MAX_VIEWS);
}

export function removeView(views: SavedView[], name: string): SavedView[] {
  return views.filter((v) => v.name !== name);
}

export function storeViews(views: SavedView[], storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(VIEWS_KEY, JSON.stringify(views));
  } catch {
    /* storage full or blocked: the views live for this visit only */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

// --- deferred, undoable actions ---------------------------------------------------------------
export interface Pending<T> {
  id: number;
  payload: T;
  dueAt: number;
}

/**
 * Honest undo: nothing is written until the window closes. `schedule` holds the action for
 * `delayMs`, then calls `commit`; `undo` within the window drops it. `flush` commits every
 * held action at once (the page is closing). `onChange` fires on every change.
 */
export class DeferredQueue<T> {
  private items = new Map<number, { item: Pending<T>; timer: ReturnType<typeof setTimeout> }>();
  private nextId = 1;

  constructor(
    private readonly commit: (payload: T) => unknown,
    private readonly delayMs = 10_000,
    private readonly onChange: () => void = () => undefined,
    private readonly now: () => number = () => Date.now(),
  ) {}

  schedule(payload: T): number {
    const id = this.nextId++;
    const item = { id, payload, dueAt: this.now() + this.delayMs };
    const timer = setTimeout(() => this.fire(id), this.delayMs);
    this.items.set(id, { item, timer });
    this.onChange();
    return id;
  }

  undo(id: number): boolean {
    const held = this.items.get(id);
    if (!held) return false;
    clearTimeout(held.timer);
    this.items.delete(id);
    this.onChange();
    return true;
  }

  /** Undo the most recently scheduled action still held. */
  undoLast(): Pending<T> | null {
    const last = [...this.items.values()].pop();
    if (!last) return null;
    this.undo(last.item.id);
    return last.item;
  }

  flush(): void {
    for (const id of [...this.items.keys()]) {
      const held = this.items.get(id);
      if (held) clearTimeout(held.timer);
      this.fire(id);
    }
  }

  pending(): Pending<T>[] {
    return [...this.items.values()].map((h) => h.item);
  }

  private fire(id: number): void {
    const held = this.items.get(id);
    if (!held) return;
    this.items.delete(id);
    this.onChange();
    void this.commit(held.item.payload);
  }
}

// --- virtual rows ---------------------------------------------------------------------------
export interface VirtualWindow {
  start: number;
  end: number; // exclusive
  padTop: number;
  padBottom: number;
}

/** Rows to render for a scroll position: the visible ones plus `overscan` on each side. */
export function virtualWindow(count: number, rowHeight: number, scrollTop: number, viewport: number, overscan = 8): VirtualWindow {
  if (count <= 0 || rowHeight <= 0) return { start: 0, end: 0, padTop: 0, padBottom: 0 };
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const visible = Math.ceil(Math.max(viewport, rowHeight) / rowHeight);
  const start = Math.max(0, Math.min(count - 1, first - overscan));
  const end = Math.min(count, first + visible + overscan);
  return { start, end, padTop: start * rowHeight, padBottom: (count - end) * rowHeight };
}

/** The scrollTop that brings row `index` into view (unchanged when it already is). */
export function scrollToRow(index: number, rowHeight: number, scrollTop: number, viewport: number, header = 0): number {
  const top = index * rowHeight;
  const bottom = top + rowHeight;
  if (top < scrollTop) return top;
  if (bottom > scrollTop + viewport - header) return bottom - viewport + header;
  return scrollTop;
}

// --- compare -------------------------------------------------------------------------------
export interface CompareSide {
  name: string;
  decision: Decision;
  contributions: Array<{ feature: string; label: string; value: number; shap: number }>;
}

export interface FeatureDiff {
  feature: string;
  label: string;
  a: number | null;
  b: number | null;
  shapA: number;
  shapB: number;
  /** b − a, in log-odds of the margin. */
  delta: number;
}

/** Every feature either case has, ordered by how much more it moved B's margin than A's. */
export function featureDiffs(a: CompareSide, b: CompareSide): FeatureDiff[] {
  const map = new Map<string, FeatureDiff>();
  for (const c of a.contributions) {
    map.set(c.feature, { feature: c.feature, label: c.label, a: c.value, b: null, shapA: c.shap, shapB: 0, delta: -c.shap });
  }
  for (const c of b.contributions) {
    const row = map.get(c.feature) ?? { feature: c.feature, label: c.label, a: null, b: null, shapA: 0, shapB: 0, delta: 0 };
    row.b = c.value;
    row.shapB = c.shap;
    row.delta = c.shap - row.shapA;
    map.set(c.feature, row);
  }
  return [...map.values()].sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));
}

const DECISION_WORD: Record<Decision, string> = { APPROVE: "approved", REFER: "referred", REJECT: "declined" };

/**
 * One sentence on why two decisions differ, from the two explanations only: the feature
 * whose contribution differs most (and the runner-up), with both inputs and the size of the
 * difference in margin log-odds.
 */
export function whyDiffer(a: CompareSide, b: CompareSide): string {
  const diffs = featureDiffs(a, b).filter((d) => Math.abs(d.delta) > 1e-9);
  if (diffs.length === 0) {
    return `${a.name} and ${b.name} have the same reasons, so the model treats them alike.`;
  }
  const [top, next] = diffs;
  const inputs = (d: FeatureDiff) =>
    d.a !== null && d.b !== null ? ` (${formatFeature(d.feature, d.a)} vs ${formatFeature(d.feature, d.b)})` : "";
  const favoured = top.delta > 0 ? b.name : a.name;
  const tail = next ? `, then ${next.label.toLowerCase()} (${Math.abs(next.delta).toFixed(2)})` : "";
  const lead =
    a.decision === b.decision
      ? `Both were ${DECISION_WORD[a.decision]}; the reasons differ most on`
      : `${a.name} was ${DECISION_WORD[a.decision]} and ${b.name} ${DECISION_WORD[b.decision]} mainly because of`;
  return `${lead} ${top.label.toLowerCase()}${inputs(top)}, which gave ${favoured} ${Math.abs(top.delta).toFixed(2)} more log-odds of repayment${tail}.`;
}

// --- time -----------------------------------------------------------------------------------
export function ageText(hours: number): string {
  if (!Number.isFinite(hours) || hours < 0) return "—";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 48) return `${Math.round(hours)} h`;
  return `${Math.round(hours / 24)} d`;
}

export function shortHash(hash: string | null | undefined): string {
  return hash ? `${hash.slice(0, 8)}…${hash.slice(-4)}` : "—";
}
