import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { scrollToRow, virtualWindow } from "../../lib/officer";

export interface Column<T> {
  id: string;
  header: string;
  align?: "left" | "right";
  cell: (row: T) => ReactNode;
  /** The header becomes a sort button (the caller sorts `rows`; see `sort` / `onSortChange`). */
  sortable?: boolean;
  /** Keep the cell's text untranslated by page translation (ids, names, hashes). */
  literal?: boolean;
  /** The column names its row (rendered as <th scope="row">, e.g. the field of a key-value table). */
  rowHeader?: boolean;
}

export interface TableSort {
  id: string;
  descending: boolean;
}

export interface DataTableProps<T> {
  caption: string;
  columns: Column<T>[];
  rows: T[];
  getRowId: (row: T) => string | number;
  selectedId?: string | number | null;
  onRowActivate?: (row: T) => void;
  /** Extra class per row (e.g. `cs-table__row--fresh` for a row the live feed just added). */
  rowClassName?: (row: T) => string | undefined;
  /** Window the rows (render only what is on screen) above this many rows. */
  virtualizeAbove?: number;
  /** Current sort, shown on the sortable column headers (aria-sort). */
  sort?: TableSort | null;
  onSortChange?: (id: string) => void;
}

const ESTIMATED_ROW = 44;

/**
 * Accessible data table. Above `virtualizeAbove` rows it renders only the rows in view (plus
 * an overscan) between two spacer rows, so 10k+ rows scroll at 60fps; `aria-rowcount` /
 * `aria-rowindex` keep the full size known to assistive tech. The selected row is scrolled
 * into view whenever the selection changes (never on a data refresh, so live inserts do not
 * move the officer's place).
 */
export function DataTable<T>({
  caption,
  columns,
  rows,
  getRowId,
  selectedId = null,
  onRowActivate,
  rowClassName,
  virtualizeAbove = 120,
  sort = null,
  onSortChange,
}: DataTableProps<T>) {
  const wrap = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLTableSectionElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(640);
  const [rowHeight, setRowHeight] = useState(ESTIMATED_ROW);
  const virtual = rows.length > virtualizeAbove;
  const frame = useRef(0);

  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setViewport(el.clientHeight || 640));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Measure a real row once rendered (density changes the row height).
  useLayoutEffect(() => {
    const first = wrap.current?.querySelector<HTMLElement>("tbody tr[data-row]");
    const h = first?.getBoundingClientRect().height;
    if (h && Math.abs(h - rowHeight) > 0.5) setRowHeight(h);
  });

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const onScroll = () => {
    if (!virtual) return;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => setScrollTop(wrap.current?.scrollTop ?? 0));
  };

  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  useEffect(() => {
    const el = wrap.current;
    if (selectedId === null || !el) return;
    const index = rowsRef.current.findIndex((row) => getRowId(row) === selectedId);
    if (index < 0) return;
    const header = head.current?.getBoundingClientRect().height ?? 0;
    const next = scrollToRow(index, rowHeight, el.scrollTop, el.clientHeight, header);
    if (next !== el.scrollTop) {
      el.scrollTop = next;
      setScrollTop(next);
    }
    // Only a new selection scrolls; see the component note.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  const win = virtual
    ? virtualWindow(rows.length, rowHeight, scrollTop, viewport)
    : { start: 0, end: rows.length, padTop: 0, padBottom: 0 };
  const shown = rows.slice(win.start, win.end);

  function onKeyDown(event: KeyboardEvent<HTMLTableRowElement>, row: T) {
    if (!onRowActivate) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onRowActivate(row);
    }
  }

  const spacer = (height: number, key: string) =>
    height > 0 ? (
      <tr key={key} className="cs-table__spacer" aria-hidden="true">
        <td colSpan={columns.length} style={{ height }} />
      </tr>
    ) : null;

  return (
    <div
      ref={wrap}
      className="cs-table-wrap cs-scroll"
      tabIndex={0}
      role="region"
      aria-label={caption}
      onScroll={onScroll}
      data-virtual={virtual ? "true" : "false"}
    >
      <table className="cs-table" aria-rowcount={rows.length + 1}>
        <caption className="cs-sr-only">{caption}</caption>
        <thead ref={head}>
          <tr aria-rowindex={1}>
            {columns.map((column) => {
              const sorted = sort?.id === column.id;
              const canSort = column.sortable && onSortChange;
              return (
                <th
                  key={column.id}
                  scope="col"
                  style={{ textAlign: column.align ?? "left" }}
                  aria-sort={canSort ? (sorted ? (sort.descending ? "descending" : "ascending") : "none") : undefined}
                >
                  {canSort ? (
                    <button type="button" className="cs-table__sort" onClick={() => onSortChange(column.id)}>
                      {column.header}
                      <span aria-hidden="true">{sorted ? (sort.descending ? " ↓" : " ↑") : ""}</span>
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {spacer(win.padTop, "pad-top")}
          {shown.map((row, offset) => {
            const id = getRowId(row);
            const selected = selectedId === id;
            return (
              <tr
                key={id}
                data-row={id}
                aria-rowindex={win.start + offset + 2}
                className={rowClassName?.(row)}
                tabIndex={onRowActivate ? 0 : undefined}
                aria-selected={onRowActivate ? selected : undefined}
                onClick={onRowActivate ? () => onRowActivate(row) : undefined}
                onKeyDown={onRowActivate ? (event) => onKeyDown(event, row) : undefined}
              >
                {columns.map((column) => {
                  const Cell = column.rowHeader ? "th" : "td";
                  return (
                    <Cell
                      key={column.id}
                      scope={column.rowHeader ? "row" : undefined}
                      className={column.align === "right" ? "cs-table__num" : undefined}
                      translate={column.literal ? "no" : undefined}
                    >
                      {column.cell(row)}
                    </Cell>
                  );
                })}
              </tr>
            );
          })}
          {spacer(win.padBottom, "pad-bottom")}
        </tbody>
      </table>
    </div>
  );
}
