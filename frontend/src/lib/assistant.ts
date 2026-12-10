import { api, refreshSession, type Contribution, type CreditPassport, type Decision, type Features, type FeatureInfo, type RecourseChange, type Thresholds } from "../api";
import { parseCommand } from "./voiceCommands";
import { glossaryFor } from "./glossary";
import { formatFeature } from "../api";
import { apiCredentials, apiUrl, authHeaders } from "./apiUrl";
import { ensureFreshSession } from "../api";

export interface CopilotSourceChip {
  id: string;
  label: string;
  timestamp: string | null;
  model_version: string | null;
  target_route: string;
  target_anchor: string | null;
}

export type CopilotCard =
  | {
      type: "gauge";
      payload: {
        estimate: number;
        low: number;
        high: number;
        n: number;
        thresholds: Thresholds;
        verdict: string;
        decision: Decision;
      };
    }
  | { type: "factors"; payload: { contributions: Contribution[] } }
  | { type: "steps"; payload: { status?: string; changes: RecourseChange[]; features: FeatureInfo[] } }
  | {
      type: "whatif";
      payload: {
        features: Features;
        baseline: Features;
        baseline_probability: number;
        probability: number;
        thresholds: Thresholds;
        catalog: FeatureInfo[];
        confidence_pct?: number;
      };
    }
  | { type: "passport"; payload: CreditPassport };

export type CopilotAction =
  | { type: "navigate"; to: string; anchor: string | null }
  | { type: "set_language"; language: string }
  | { type: "review_requested"; event_id: number; created_at: string };

export interface CopilotMessage {
  id: string;
  conversation_id: string;
  role: "user" | "assistant";
  content: string;
  cards: CopilotCard[];
  sources: CopilotSourceChip[];
  actions: CopilotAction[];
  suggestions: string[];
  mode: string;
  ai_generated: boolean;
  feedback: "up" | "down" | null;
  created_at: string;
  streaming?: boolean;
}

export interface CopilotConversationSummary {
  id: string;
  title: string;
  language: string;
  created_at: string;
  updated_at: string;
  message_count: number;
}

export interface CopilotConversation extends CopilotConversationSummary {
  messages: CopilotMessage[];
}

export interface CopilotPreferences {
  opt_in: boolean;
  ai_available: boolean;
  mode: "llm" | "lite";
  model?: string;
}

export interface CopilotSuggestionsPayload {
  suggestions: string[];
  context: {
    has_result: boolean;
    decision?: Decision | null;
    verdict?: string | null;
    range?: {
      low_pct: number;
      high_pct: number;
      estimate_pct: number;
      sample_size_n: number;
    } | null;
    thresholds?: { approve_pct: number; refer_pct: number } | null;
    model_version?: string | null;
    scored_at?: string | null;
    consent?: { decision: boolean; human_review: boolean; research: boolean } | null;
    mode: "llm" | "lite";
  };
}

export interface OfficerCaseCopilotBrief {
  summary_lines: string[];
  why_refer: string;
  draft_memo_rationale: string;
  ai_drafted: boolean;
  auto_submitted: boolean;
  mode: "llm" | "lite";
  model: string;
  sources: CopilotSourceChip[];
}

async function reqJson<T>(path: string, init?: RequestInit): Promise<T> {
  const send = async () => {
    await ensureFreshSession();
    return fetch(apiUrl(`/api/assistant${path}`), {
      ...init,
      credentials: apiCredentials(),
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(),
        ...(init?.headers ?? {}),
      },
    });
  };
  let res = await send();
  if (res.status === 401 && (await refreshSession())) res = await send();
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (typeof body.detail === "string") msg = body.detail;
    } catch {
      /* ignore */
    }
    throw Object.assign(new Error(msg), { status: res.status });
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

/** Smoothly scroll to and pulse the matching dashboard card referenced by a Sources chip. */
export function pulseDashboardElement(anchor: string | null): boolean {
  if (!anchor || typeof document === "undefined") return false;
  const target =
    document.getElementById(anchor) ??
    document.querySelector<HTMLElement>(`[data-source-target="${anchor}"]`);
  if (!target) return false;
  const card = target.closest<HTMLElement>(".cs-card, .cs-tile, .cs-passport") ?? target;
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  card.classList.remove("cs-source-pulse");
  void card.offsetWidth;
  card.classList.add("cs-source-pulse");
  window.setTimeout(() => card.classList.remove("cs-source-pulse"), 1800);
  return true;
}

/** Pure offline client-side lite fallback reusing voiceCommands intents & glossary. */
async function localOfflineReply(message: string): Promise<{
  content: string;
  cards: CopilotCard[];
  sources: CopilotSourceChip[];
  actions: CopilotAction[];
  suggestions: string[];
}> {
  const cmd = parseCommand(message);
  if (cmd.kind === "language") {
    return {
      content: `Switching language to ${cmd.code}.`,
      cards: [],
      sources: [],
      actions: [{ type: "set_language", language: cmd.code }],
      suggestions: ["Open result", "Why did I get these reasons?"],
    };
  }
  for (const term of Object.keys({ range: 1, estimate: 1, calibration: 1, threshold: 1, shap: 1, recourse: 1, stability: 1, synthetic: 1 })) {
    if (message.toLowerCase().includes(term)) {
      const def = glossaryFor(term);
      if (def) {
        return {
          content: `${term}: ${def}`,
          cards: [],
          sources: [],
          actions: [],
          suggestions: ["Explain my result", "What steps would help?"],
        };
      }
    }
  }
  try {
    const [detail, card] = await Promise.all([api.myApplicant(), api.modelCard()]);
    const score = detail.history[detail.history.length - 1];
    if (score && cmd.kind === "scroll" && cmd.target === "reasons") {
      const contribs = score.explanation?.contributions?.slice(0, 3) ?? [];
      return {
        content: contribs.map((c) => `- ${c.label} (${formatFeature(c.feature, c.value)}): ${c.reason}`).join("\n"),
        cards: [{ type: "factors", payload: { contributions: contribs } }],
        sources: [
          {
            id: "reasons-section",
            label: `Decision reasons (${score.model_version})`,
            timestamp: score.scored_at,
            model_version: score.model_version,
            target_route: "/home",
            target_anchor: "tile-reasons",
          },
        ],
        actions: [],
        suggestions: ["What steps would help?"],
      };
    }
    if (score && cmd.kind === "scroll" && cmd.target === "goals") {
      return {
        content:
          score.recourse.changes.length > 0
            ? score.recourse.changes.map((c) => `- ${c.plain_text}`).join("\n")
            : "No additional improvement steps are needed right now.",
        cards: [{ type: "steps", payload: { status: score.recourse.status, changes: score.recourse.changes, features: card.features } }],
        sources: [
          {
            id: "goals-section",
            label: `Improvement steps (${score.model_version})`,
            timestamp: score.scored_at,
            model_version: score.model_version,
            target_route: "/improve",
            target_anchor: "improve-ladder",
          },
        ],
        actions: [],
        suggestions: ["Try what-if sliders"],
      };
    }
    if (score) {
      return {
        content: `Offline lite mode: your recorded decision is ${score.decision} under ${score.model_version}. Policy cut-offs are ${(score.thresholds.refer * 100).toFixed(1)}% review and ${(score.thresholds.approve * 100).toFixed(1)}% approval.`,
        cards: [],
        sources: [
          {
            id: "result-gauge",
            label: `Score (${score.model_version})`,
            timestamp: score.scored_at,
            model_version: score.model_version,
            target_route: "/result",
            target_anchor: "result-range",
          },
        ],
        actions: [],
        suggestions: ["Show reasons", "Show improvement steps"],
      };
    }
  } catch {
    /* keep simple offline glossary fallback */
  }
  return {
    content:
      "Offline lite mode: I can explain CreditSetu terms (range, calibration, threshold, recourse, SHAP, stability) or navigate to your result, improve steps, consent, and passport pages.",
    cards: [],
    sources: [],
    actions: cmd.kind === "scroll" ? [{ type: "navigate", to: cmd.target === "reasons" ? "/home" : `/${cmd.target}`, anchor: null }] : [],
    suggestions: ["What is range?", "What is calibration?"],
  };
}

export const assistantApi = {
  preferences: () => reqJson<CopilotPreferences>("/preferences"),
  setPreferences: (opt_in: boolean) => reqJson<CopilotPreferences>("/preferences", { method: "PUT", body: JSON.stringify({ opt_in }) }),
  suggestions: (language: string) => reqJson<CopilotSuggestionsPayload>(`/suggestions?language=${encodeURIComponent(language)}`),
  conversations: () => reqJson<CopilotConversationSummary[]>("/conversations"),
  conversation: (id: string) => reqJson<CopilotConversation>(`/conversations/${encodeURIComponent(id)}`),
  deleteConversation: (id: string) => reqJson<void>(`/conversations/${encodeURIComponent(id)}`, { method: "DELETE" }),
  deleteAllConversations: () => reqJson<void>("/conversations", { method: "DELETE" }),
  feedback: (messageId: string, feedback: "up" | "down" | null) =>
    reqJson<{ id: string; feedback: string | null }>(`/messages/${encodeURIComponent(messageId)}/feedback`, {
      method: "POST",
      body: JSON.stringify({ feedback }),
    }),
  officerCaseCopilot: (applicant_id: string) =>
    reqJson<OfficerCaseCopilotBrief>(`/officer/case-copilot?applicant_id=${encodeURIComponent(applicant_id)}`),

  async streamChat(
    params: { conversation_id?: string | null; message: string; language: string },
    callbacks: {
      onMeta?: (meta: { conversation_id: string; message_id: string; mode: string }) => void;
      onDelta?: (delta: string) => void;
      onCard?: (card: CopilotCard) => void;
      onAction?: (action: CopilotAction) => void;
      onSources?: (sources: CopilotSourceChip[]) => void;
      onSuggestions?: (chips: string[]) => void;
      onDone?: (payload: {
        conversation_id: string;
        message_id: string;
        mode: string;
        content: string;
        cards: CopilotCard[];
        sources: CopilotSourceChip[];
        actions: CopilotAction[];
        suggestions: string[];
      }) => void;
    },
  ): Promise<void> {
    const send = async () => {
      await ensureFreshSession();
      return fetch(apiUrl("/api/assistant/chat"), {
        method: "POST",
        credentials: apiCredentials(),
        headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...authHeaders() },
        body: JSON.stringify({
          conversation_id: params.conversation_id ?? null,
          message: params.message,
          language: params.language,
        }),
      });
    };

    let res: Response;
    try {
      res = await send();
      if (res.status === 401 && (await refreshSession())) res = await send();
    } catch {
      const local = await localOfflineReply(params.message);
      const cid = params.conversation_id ?? `local-${Date.now()}`;
      const mid = `local-msg-${Date.now()}`;
      callbacks.onMeta?.({ conversation_id: cid, message_id: mid, mode: "lite" });
      callbacks.onDelta?.(local.content);
      local.cards.forEach((c) => callbacks.onCard?.(c));
      local.actions.forEach((a) => callbacks.onAction?.(a));
      if (local.sources.length) callbacks.onSources?.(local.sources);
      callbacks.onSuggestions?.(local.suggestions);
      callbacks.onDone?.({ conversation_id: cid, message_id: mid, mode: "lite", ...local });
      return;
    }

    if (!res.ok) {
      if (res.status === 404 || res.status >= 500) {
        const local = await localOfflineReply(params.message);
        const cid = params.conversation_id ?? `local-${Date.now()}`;
        const mid = `local-msg-${Date.now()}`;
        callbacks.onMeta?.({ conversation_id: cid, message_id: mid, mode: "lite" });
        callbacks.onDelta?.(local.content);
        local.cards.forEach((c) => callbacks.onCard?.(c));
        local.actions.forEach((a) => callbacks.onAction?.(a));
        if (local.sources.length) callbacks.onSources?.(local.sources);
        callbacks.onSuggestions?.(local.suggestions);
        callbacks.onDone?.({ conversation_id: cid, message_id: mid, mode: "lite", ...local });
        return;
      }
      let msg = `${res.status} ${res.statusText}`;
      try {
        const body = await res.json();
        if (typeof body.detail === "string") msg = body.detail;
      } catch {
        /* ignore */
      }
      throw Object.assign(new Error(msg), { status: res.status });
    }

    const reader = res.body?.getReader();
    if (!reader) throw new Error("Streaming unavailable");
    const decoder = new TextDecoder();
    let buf = "";

    const handleFrame = (rawBlock: string) => {
      let eventType = "message";
      const dataLines: string[] = [];
      for (const line of rawBlock.split(/\r?\n/)) {
        if (line.startsWith("event:")) eventType = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) return;
      const data = JSON.parse(dataLines.join("\n"));
      if (eventType === "meta") callbacks.onMeta?.(data);
      else if (eventType === "delta") callbacks.onDelta?.(String(data.text ?? ""));
      else if (eventType === "card") callbacks.onCard?.(data);
      else if (eventType === "action") callbacks.onAction?.(data);
      else if (eventType === "sources") callbacks.onSources?.(data.sources ?? []);
      else if (eventType === "suggestions") callbacks.onSuggestions?.(data.chips ?? []);
      else if (eventType === "done") callbacks.onDone?.(data);
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let sep = buf.indexOf("\n\n");
      while (sep !== -1) {
        const block = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        if (block.trim()) handleFrame(block);
        sep = buf.indexOf("\n\n");
      }
    }
    if (buf.trim()) handleFrame(buf);
  },
};
