import { useEffect, useState } from "react";
import { Undo2 } from "lucide-react";
import { AnimatePresence, useTabVisible } from "../../motion";
import { Toast } from "../ui";
import { ACTION_LABEL } from "../../lib/officer";
import type { Pending } from "../../lib/officer";
import type { OfficerTask } from "./useDeferredActions";
import { caseLabel } from "../../lib/ids";

const TONE = { approve: "approve", decline: "reject", escalate: "refer" } as const;

function describe(task: OfficerTask): string {
  const who = task.cases.length === 1 ? caseLabel(task.cases[0].reference, task.cases[0].id, "case ") : `${task.cases.length} cases`;
  return `${ACTION_LABEL[task.action]} ${who}`;
}

/**
 * The newest held action with its countdown and an Undo button (also `u`). The countdown
 * text updates once a second while the tab is visible; the write itself is timed by the queue.
 */
export function UndoToast({ pending, onUndo }: { pending: Pending<OfficerTask>[]; onUndo: (id: number) => void }) {
  const latest = pending[pending.length - 1] ?? null;
  const visible = useTabVisible();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!latest || !visible) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [latest, visible]);

  const seconds = latest ? Math.max(0, Math.ceil((latest.dueAt - now) / 1000)) : 0;
  const more = pending.length - 1;
  return (
    <div className="cs-undo" aria-live="polite">
      <AnimatePresence>
        {latest ? (
          <Toast key={latest.id} tone={TONE[latest.payload.action]} title={`${describe(latest.payload)} · saves in ${seconds} s`}>
            <span className="cs-undo__reason">“{latest.payload.reason}”</span>
            {more > 0 ? <span className="cs-undo__more"> · {more} more waiting</span> : null}
            <button type="button" className="cs-undo__btn" onClick={() => onUndo(latest.id)} data-undo={latest.id}>
              <Undo2 aria-hidden="true" focusable="false" size={14} />
              Undo <kbd className="cs-kbd">u</kbd>
            </button>
          </Toast>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
