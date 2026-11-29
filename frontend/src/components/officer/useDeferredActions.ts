import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api";
import { ACTION_DECISION, DeferredQueue, type OfficerAction, type Pending } from "../../lib/officer";

export interface OfficerTask {
  action: OfficerAction;
  reason: string;
  cases: Array<{ id: string; reference: string | null }>;
}

export const UNDO_MS = 10_000;

/** Write one task: an override per case (approve / decline) or an escalation note. */
export async function commitTask(task: OfficerTask): Promise<void> {
  for (const c of task.cases) {
    const decision = ACTION_DECISION[task.action];
    if (decision) await api.override(c.id, decision, task.reason);
    else await api.note(c.id, task.reason, "escalate");
  }
}

/**
 * Officer actions with a 10 s undo. Nothing reaches the API until the window closes; leaving
 * the page commits what is still held (the officer chose it). `onCommitted` runs after each
 * write, `onError` if one fails.
 */
export function useDeferredActions({
  onCommitted,
  onError,
  delayMs = UNDO_MS,
}: {
  onCommitted?: (task: OfficerTask) => void;
  onError?: (task: OfficerTask, message: string) => void;
  delayMs?: number;
} = {}) {
  const [pending, setPending] = useState<Pending<OfficerTask>[]>([]);
  const callbacks = useRef({ onCommitted, onError });
  callbacks.current = { onCommitted, onError };
  const queue = useRef<DeferredQueue<OfficerTask> | null>(null);
  if (!queue.current) {
    queue.current = new DeferredQueue<OfficerTask>(
      (task) =>
        commitTask(task).then(
          () => callbacks.current.onCommitted?.(task),
          (cause: unknown) => callbacks.current.onError?.(task, cause instanceof Error ? cause.message : "The action was not saved"),
        ),
      delayMs,
      () => setPending(queue.current?.pending() ?? []),
    );
  }

  useEffect(() => {
    const q = queue.current;
    return () => q?.flush();
  }, []);

  const schedule = useCallback((task: OfficerTask) => queue.current!.schedule(task), []);
  const undo = useCallback((id: number) => queue.current!.undo(id), []);
  const undoLast = useCallback(() => queue.current!.undoLast(), []);
  return { pending, schedule, undo, undoLast };
}
