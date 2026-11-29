import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  Bot,
  MessageSquarePlus,
  Mic,
  Send,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Volume2,
  Square,
} from "lucide-react";
import {
  assistantApi,
  pulseDashboardElement,
  type CopilotCard,
  type CopilotConversationSummary,
  type CopilotMessage,
  type CopilotPreferences,
  type CopilotSourceChip,
  type CopilotSuggestionsPayload,
} from "../../lib/assistant";
import { CopilotStructuredCard } from "./StructuredCards";
import { Button, Pill, Switch } from "../ui";
import { SPEECH_LANG, type LangCode } from "../../i18n";
import i18n from "../../i18n";
import { getTTS } from "../../lib/tts";
import { splitSentences } from "../../lib/speech";
import { getRecognitionCtor } from "../applicant/VoiceCommands";
import { serverCanTranscribe, toWav16k, transcribe } from "../../lib/voiceServer";

const LOCAL_OPT_IN_KEY = "creditsetu-copilot-optin";

function formatShortTime(value: string | null | undefined, lang: string): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString(lang === "hing" ? "en-IN" : lang, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function readLocalOptIn(): boolean {
  try {
    return localStorage.getItem(LOCAL_OPT_IN_KEY) !== "off";
  } catch {
    return true;
  }
}

export interface SetuCopilotProps {
  layout: "workspace" | "drawer";
  onCloseDrawer?: () => void;
}

/**
 * Setu Copilot:
 *  - On `/help` (`layout="workspace"`): three-pane workspace (conversation list, thread,
 *    suggestions & live context card).
 *  - Elsewhere (`layout="drawer"`): docked drawer launched from the floating Copilot button.
 *
 * Includes streaming SSE replies, structured cards ({gauge, factors, steps, whatif, passport}),
 * Sources chips that scroll to and pulse the matching dashboard element, Listen per message,
 * hold-to-talk with waveform, thumbs feedback, "AI" label, opt-in switch, and Delete my chat.
 */
export function SetuCopilot({ layout, onCloseDrawer }: SetuCopilotProps) {
  const { t, i18n: i18nInst } = useTranslation();
  const lang = (i18nInst.language || "en") as LangCode;
  const location = useLocation();
  const navigate = useNavigate();

  const [prefs, setPrefs] = useState<CopilotPreferences>(() => ({
    opt_in: readLocalOptIn(),
    ai_available: false,
    mode: "lite",
  }));
  const [conversations, setConversations] = useState<CopilotConversationSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<CopilotMessage[]>([]);
  const [contextData, setContextData] = useState<CopilotSuggestionsPayload | null>(null);

  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState("");
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  // Hold-to-talk state + waveform levels
  const [holding, setHolding] = useState(false);
  const [voiceNote, setVoiceNote] = useState("");
  const recRef = useRef<{ abort(): void; stop(): void } | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);

  const refreshSidebar = useCallback(async () => {
    try {
      const [prefRes, listRes, sugRes] = await Promise.allSettled([
        assistantApi.preferences(),
        assistantApi.conversations(),
        assistantApi.suggestions(lang),
      ]);
      if (prefRes.status === "fulfilled") setPrefs(prefRes.value);
      if (listRes.status === "fulfilled") setConversations(listRes.value);
      if (sugRes.status === "fulfilled") setContextData(sugRes.value);
    } catch {
      /* offline or unstubbed API: keep defaults seamlessly */
    }
  }, [lang]);

  useEffect(() => {
    void refreshSidebar();
  }, [refreshSidebar]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length]);

  useEffect(() => {
    return () => {
      recRef.current?.abort();
      if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    };
  }, []);

  async function selectConversation(id: string) {
    setActiveId(id);
    setChatError("");
    try {
      const full = await assistantApi.conversation(id);
      setMessages(full.messages);
    } catch {
      setMessages([]);
    }
  }

  function startNewChat() {
    setActiveId(null);
    setMessages([]);
    setChatError("");
  }

  async function toggleOptIn(next: boolean) {
    setPrefs((curr) => ({ ...curr, opt_in: next }));
    try {
      localStorage.setItem(LOCAL_OPT_IN_KEY, next ? "on" : "off");
    } catch {
      /* ignore */
    }
    try {
      const updated = await assistantApi.setPreferences(next);
      setPrefs(updated);
    } catch {
      /* local preference already applied in offline mode */
    }
  }

  async function handleDeleteChat() {
    setChatError("");
    if (activeId) {
      setConversations((list) => list.filter((c) => c.id !== activeId));
      setMessages([]);
      const deletedId = activeId;
      setActiveId(null);
      try {
        await assistantApi.deleteConversation(deletedId);
      } catch {
        /* ignore offline */
      }
      return;
    }
    setConversations([]);
    setMessages([]);
    try {
      await assistantApi.deleteAllConversations();
    } catch {
      /* ignore offline */
    }
  }

  async function handleDeleteAll() {
    setChatError("");
    setConversations([]);
    setMessages([]);
    setActiveId(null);
    try {
      await assistantApi.deleteAllConversations();
    } catch {
      /* ignore offline */
    }
  }

  const sendMessage = useCallback(
    async (textRaw: string) => {
      const text = textRaw.trim();
      if (!text || sending || !prefs.opt_in) return;
      setDraft("");
      setChatError("");
      setSending(true);

      const userMsgId = `u-${Date.now()}`;
      const tempBotId = `a-${Date.now()}`;
      const nowIso = new Date().toISOString();

      setMessages((curr) => [
        ...curr,
        {
          id: userMsgId,
          conversation_id: activeId ?? "",
          role: "user",
          content: text,
          cards: [],
          sources: [],
          actions: [],
          suggestions: [],
          mode: "user",
          ai_generated: false,
          feedback: null,
          created_at: nowIso,
        },
        {
          id: tempBotId,
          conversation_id: activeId ?? "",
          role: "assistant",
          content: "",
          cards: [],
          sources: [],
          actions: [],
          suggestions: [],
          mode: prefs.mode,
          ai_generated: true,
          feedback: null,
          created_at: nowIso,
          streaming: true,
        },
      ]);

      try {
        let resolvedConvId = activeId ?? "";
        await assistantApi.streamChat(
          { conversation_id: activeId, message: text, language: lang },
          {
            onMeta: (meta) => {
              resolvedConvId = meta.conversation_id;
              if (resolvedConvId && !activeId) setActiveId(resolvedConvId);
              setMessages((curr) =>
                curr.map((m) =>
                  m.id === tempBotId
                    ? { ...m, id: meta.message_id || tempBotId, conversation_id: resolvedConvId, mode: meta.mode }
                    : m,
                ),
              );
            },
            onDelta: (chunk) => {
              setMessages((curr) =>
                curr.map((m) =>
                  m.id === tempBotId || m.streaming
                    ? { ...m, content: m.content + chunk }
                    : m,
                ),
              );
            },
            onCard: (card: CopilotCard) => {
              setMessages((curr) =>
                curr.map((m) =>
                  m.streaming || m.id === tempBotId
                    ? { ...m, cards: [...m.cards, card] }
                    : m,
                ),
              );
            },
            onSources: (sources: CopilotSourceChip[]) => {
              setMessages((curr) =>
                curr.map((m) =>
                  m.streaming || m.id === tempBotId ? { ...m, sources } : m,
                ),
              );
            },
            onAction: (action) => {
              if (action.type === "set_language") {
                try {
                  localStorage.setItem("creditsetu-lang", action.language);
                } catch {
                  /* ignore */
                }
                void i18n.changeLanguage(action.language);
              } else if (action.type === "navigate") {
                const targetUrl = action.anchor ? `${action.to}#${action.anchor}` : action.to;
                navigate(targetUrl);
              }
            },
            onSuggestions: (chips) => {
              setContextData((prev) => (prev ? { ...prev, suggestions: chips } : prev));
            },
            onDone: (payload) => {
              setMessages((curr) =>
                curr.map((m) =>
                  m.streaming || m.id === payload.message_id || m.id === tempBotId
                    ? {
                        ...m,
                        id: payload.message_id || tempBotId,
                        conversation_id: payload.conversation_id || resolvedConvId,
                        content: payload.content || m.content,
                        cards: payload.cards?.length ? payload.cards : m.cards,
                        sources: payload.sources?.length ? payload.sources : m.sources,
                        suggestions: payload.suggestions ?? [],
                        mode: payload.mode,
                        streaming: false,
                      }
                    : m,
                ),
              );
              if (payload.conversation_id) setActiveId(payload.conversation_id);
              void refreshSidebar();
            },
          },
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : t("home.noAnswer");
        setChatError(msg);
        setMessages((curr) => curr.filter((m) => m.id !== tempBotId));
      } finally {
        setSending(false);
      }
    },
    [activeId, lang, navigate, prefs.mode, prefs.opt_in, refreshSidebar, sending, t],
  );

  function submit(e: FormEvent) {
    e.preventDefault();
    void sendMessage(draft);
  }

  async function toggleSpeak(msg: CopilotMessage) {
    const tts = getTTS();
    if (speakingId === msg.id) {
      tts.cancel();
      setSpeakingId(null);
      return;
    }
    setSpeakingId(msg.id);
    try {
      const route = await tts.routeFor(lang);
      if (route === null) {
        setSpeakingId(null);
        return;
      }
      await tts.speakSentences(splitSentences(msg.content), lang);
    } catch {
      /* ignore TTS failure */
    } finally {
      setSpeakingId((curr) => (curr === msg.id ? null : curr));
    }
  }

  async function sendFeedback(msgId: string, val: "up" | "down") {
    const target = messages.find((m) => m.id === msgId);
    const next = target?.feedback === val ? null : val;
    setMessages((curr) => curr.map((m) => (m.id === msgId ? { ...m, feedback: next } : m)));
    try {
      await assistantApi.feedback(msgId, next);
    } catch {
      /* ignore in offline mode */
    }
  }

  function clickSourceChip(chip: CopilotSourceChip) {
    const sameRoute = location.pathname === chip.target_route;
    if (sameRoute && chip.target_anchor) {
      pulseDashboardElement(chip.target_anchor);
      if (layout === "drawer") onCloseDrawer?.();
      return;
    }
    const url = chip.target_anchor ? `${chip.target_route}#${chip.target_anchor}` : chip.target_route;
    navigate(url);
    if (layout === "drawer") onCloseDrawer?.();
  }

  // Hold-to-talk handlers (press and hold pointer or Space/Enter toggle)
  async function startHoldTalk() {
    if (holding || !prefs.opt_in) return;
    setVoiceNote("");
    const Ctor = getRecognitionCtor();
    if (Ctor) {
      try {
        const rec = new Ctor();
        rec.lang = SPEECH_LANG[lang] ?? "en-IN";
        rec.interimResults = false;
        rec.maxAlternatives = 1;
        rec.continuous = false;
        rec.onresult = (event) => {
          setHolding(false);
          const transcript = event.results?.[0]?.[0]?.transcript?.trim() ?? "";
          if (transcript) void sendMessage(transcript);
        };
        rec.onerror = () => {
          setHolding(false);
          setVoiceNote(t("voice.micFailed"));
        };
        rec.onend = () => setHolding(false);
        recRef.current = rec;
        rec.start();
        setHolding(true);
        return;
      } catch {
        /* try server mic path below */
      }
    }

    const canRecord =
      typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
    if (!canRecord || !(await serverCanTranscribe(lang))) {
      setVoiceNote(t("voice.micUnavailable"));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: Blob[] = [];
      const media = new MediaRecorder(stream);
      recorderRef.current = media;
      media.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      media.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop());
        setHolding(false);
        if (!chunks.length) return;
        void (async () => {
          try {
            const wav = await toWav16k(new Blob(chunks, { type: media.mimeType }));
            const transcript = await transcribe(wav, lang);
            if (transcript.trim()) void sendMessage(transcript);
          } catch {
            setVoiceNote(t("voice.micFailed"));
          }
        })();
      };
      media.start();
      setHolding(true);
    } catch {
      setVoiceNote(t("voice.micBlocked"));
    }
  }

  function stopHoldTalk() {
    if (!holding) return;
    setHolding(false);
    try {
      recRef.current?.stop();
    } catch {
      /* ignore */
    }
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  }

  const quickReplies = contextData?.suggestions ?? [
    t("copilot.quickResult"),
    t("copilot.quickReasons"),
    t("copilot.quickImprove"),
    t("copilot.quickConsent"),
  ];
  const ctx = contextData?.context;

  const listPane = (
    <aside className="cs-copilot__pane cs-copilot__pane--list" aria-label={t("copilot.conversationsLabel")}>
      <div className="cs-copilot__pane-head">
        <span className="cs-copilot__ai-tag">
          <Bot aria-hidden="true" focusable="false" size={14} />
          {t("copilot.aiLabel")}
        </span>
        <Button type="button" size="sm" variant="secondary" onClick={startNewChat}>
          <MessageSquarePlus aria-hidden="true" focusable="false" size={14} />
          {t("copilot.newChat")}
        </Button>
      </div>

      <div className="cs-copilot__optin">
        <Switch
          label={t("copilot.optInLabel")}
          description={t("copilot.optInDesc")}
          checked={prefs.opt_in}
          onChange={(val) => void toggleOptIn(val)}
        />
      </div>

      <ul className="cs-copilot__conv-list">
        {conversations.length === 0 ? (
          <li className="cs-caption">{t("copilot.noHistory")}</li>
        ) : (
          conversations.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className={`cs-copilot__conv-btn ${c.id === activeId ? "cs-copilot__conv-btn--active" : ""}`}
                onClick={() => void selectConversation(c.id)}
              >
                <span className="cs-copilot__conv-title">{c.title}</span>
                <span className="cs-caption">{c.message_count} msgs</span>
              </button>
            </li>
          ))
        )}
      </ul>

      <div className="cs-copilot__pane-foot">
        <Button type="button" size="sm" variant="ghost" onClick={() => void handleDeleteChat()}>
          <Trash2 aria-hidden="true" focusable="false" size={14} />
          {t("copilot.deleteChat")}
        </Button>
        {conversations.length > 1 ? (
          <Button type="button" size="sm" variant="ghost" onClick={() => void handleDeleteAll()}>
            {t("copilot.deleteAll")}
          </Button>
        ) : null}
      </div>
    </aside>
  );

  const threadPane = (
    <div className="cs-copilot__pane cs-copilot__pane--thread">
      <div className="cs-copilot__thread-head">
        <div className="cs-copilot__thread-meta">
          <Pill>{t("copilot.aiLabel")}</Pill>
          <Pill>{prefs.mode === "llm" ? (prefs.model || t("copilot.modeLive")) : t("copilot.modeLite")}</Pill>
        </div>
        {layout === "drawer" ? (
          <div className="cs-copilot__drawer-tools">
            <Switch
              label={t("copilot.optInShort")}
              checked={prefs.opt_in}
              onChange={(val) => void toggleOptIn(val)}
            />
            <Button type="button" size="sm" variant="ghost" onClick={() => void handleDeleteChat()}>
              <Trash2 aria-hidden="true" focusable="false" size={14} />
              {t("copilot.deleteChat")}
            </Button>
          </div>
        ) : null}
      </div>

      {!prefs.opt_in ? (
        <div className="cs-copilot__opted-out" role="status">
          <p>{t("copilot.optedOutMessage")}</p>
          <Button type="button" size="sm" onClick={() => void toggleOptIn(true)}>
            {t("copilot.enableOptIn")}
          </Button>
        </div>
      ) : (
        <>
          <div className="cs-copilot__messages" role="log" aria-live="polite" aria-label={t("copilot.threadLabel")}>
            {messages.length === 0 ? (
              <div className="cs-copilot__welcome">
                <Sparkles aria-hidden="true" focusable="false" size={20} />
                <p>{t("copilot.welcome")}</p>
                <p className="cs-caption">{t("copilot.safetyNote")}</p>
              </div>
            ) : null}

            {messages.map((msg) => (
              <article
                key={msg.id}
                className={`cs-copilot__msg cs-copilot__msg--${msg.role}`}
                data-msg-role={msg.role}
              >
                <div className="cs-copilot__msg-head">
                  <span className="cs-copilot__msg-who">
                    {msg.role === "assistant" ? (
                      <>
                        <Pill>{t("copilot.aiLabel")}</Pill>
                        <span>{t("copilot.name")}</span>
                      </>
                    ) : (
                      <span>{t("copilot.you")}</span>
                    )}
                  </span>
                  {msg.role === "assistant" && msg.content ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => void toggleSpeak(msg)}
                      aria-label={speakingId === msg.id ? t("voice.stop") : t("voice.speak")}
                    >
                      {speakingId === msg.id ? (
                        <Square aria-hidden="true" focusable="false" size={13} />
                      ) : (
                        <Volume2 aria-hidden="true" focusable="false" size={13} />
                      )}
                      {speakingId === msg.id ? t("voice.stop") : t("voice.speak")}
                    </Button>
                  ) : null}
                </div>

                <div className="cs-copilot__msg-body">
                  {msg.content || (msg.streaming ? t("copilot.thinking") : "")}
                </div>

                {msg.cards?.length ? (
                  <div className="cs-copilot__cards">
                    {msg.cards.map((card, idx) => (
                      <CopilotStructuredCard key={`${msg.id}-c-${idx}-${card.type}`} card={card} />
                    ))}
                  </div>
                ) : null}

                {msg.sources?.length ? (
                  <div className="cs-copilot__sources" aria-label={t("copilot.sourcesLabel")}>
                    <span className="cs-caption">{t("copilot.sourcesLabel")}:</span>
                    {msg.sources.map((src) => (
                      <button
                        key={src.id}
                        type="button"
                        className="cs-chip cs-copilot__source-chip"
                        onClick={() => clickSourceChip(src)}
                      >
                        <span>
                          {src.model_version ?? src.label}
                          {src.timestamp ? ` · ${formatShortTime(src.timestamp, lang)}` : ""}
                        </span>
                        <ArrowUpRight aria-hidden="true" focusable="false" size={12} />
                      </button>
                    ))}
                  </div>
                ) : null}

                {msg.role === "assistant" && !msg.streaming ? (
                  <div className="cs-copilot__feedback" role="group" aria-label={t("copilot.feedbackLabel")}>
                    <button
                      type="button"
                      className={`cs-icon-btn ${msg.feedback === "up" ? "cs-icon-btn--active" : ""}`}
                      aria-label={t("copilot.thumbsUp")}
                      aria-pressed={msg.feedback === "up"}
                      onClick={() => void sendFeedback(msg.id, "up")}
                    >
                      <ThumbsUp aria-hidden="true" focusable="false" size={14} />
                    </button>
                    <button
                      type="button"
                      className={`cs-icon-btn ${msg.feedback === "down" ? "cs-icon-btn--active" : ""}`}
                      aria-label={t("copilot.thumbsDown")}
                      aria-pressed={msg.feedback === "down"}
                      onClick={() => void sendFeedback(msg.id, "down")}
                    >
                      <ThumbsDown aria-hidden="true" focusable="false" size={14} />
                    </button>
                  </div>
                ) : null}
              </article>
            ))}
            <div ref={threadEndRef} />
          </div>

          <div className="cs-copilot__quick" role="group" aria-label={t("copilot.suggestionsTitle")}>
            {quickReplies.map((chip) => (
              <button
                key={chip}
                type="button"
                className="cs-chip"
                disabled={sending}
                onClick={() => void sendMessage(chip)}
              >
                {chip}
              </button>
            ))}
          </div>

          {chatError ? (
            <p className="cs-case__error" role="alert">
              {chatError}
            </p>
          ) : null}
          {voiceNote ? (
            <p className="cs-caption" role="status">
              {voiceNote}
            </p>
          ) : null}

          <form className="cs-copilot__composer" onSubmit={submit}>
            <button
              type="button"
              className={`cs-btn cs-btn--secondary cs-btn--sm cs-copilot__mic ${holding ? "cs-copilot__mic--active" : ""}`}
              aria-label={holding ? t("copilot.releaseToSend") : t("copilot.holdToTalk")}
              aria-pressed={holding}
              onPointerDown={() => void startHoldTalk()}
              onPointerUp={stopHoldTalk}
              onPointerCancel={stopHoldTalk}
              onPointerLeave={() => holding && stopHoldTalk()}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  if (holding) stopHoldTalk();
                  else void startHoldTalk();
                }
              }}
            >
              {holding ? (
                <span className="cs-voicewave cs-voicewave--on cs-voicewave--btn" aria-hidden="true" data-copilot-wave="on">
                  <span className="cs-voicewave__bar" />
                  <span className="cs-voicewave__bar" />
                  <span className="cs-voicewave__bar" />
                  <span className="cs-voicewave__bar" />
                </span>
              ) : (
                <Mic aria-hidden="true" focusable="false" size={16} />
              )}
              <span className="cs-sr-only">{holding ? t("copilot.releaseToSend") : t("copilot.holdToTalk")}</span>
            </button>

            <input
              type="text"
              className="cs-input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={t("copilot.placeholder")}
              aria-label={t("copilot.placeholder")}
              disabled={sending}
            />
            <Button type="submit" size="sm" disabled={sending || !draft.trim()} aria-label={t("copilot.send")}>
              <Send aria-hidden="true" focusable="false" size={16} />
            </Button>
          </form>
        </>
      )}
    </div>
  );

  const contextPane = (
    <aside className="cs-copilot__pane cs-copilot__pane--context" aria-label={t("copilot.contextTitle")}>
      <section className="cs-copilot__context-card">
        <h3 className="cs-subhead">{t("copilot.contextTitle")}</h3>
        {ctx?.has_result && ctx.range ? (
          <dl className="cs-copilot__context-facts">
            <div>
              <dt>{t("result.range")}</dt>
              <dd>{ctx.range.low_pct}% – {ctx.range.high_pct}%</dd>
            </div>
            <div>
              <dt>{t("applicant.decisionTitle")}</dt>
              <dd>{ctx.decision}</dd>
            </div>
            <div>
              <dt>{t("home.receiptModel")}</dt>
              <dd className="cs-mono">{ctx.model_version}</dd>
            </div>
            <div>
              <dt>{t("home.receiptScored")}</dt>
              <dd>{formatShortTime(ctx.scored_at, lang)}</dd>
            </div>
          </dl>
        ) : (
          <p className="cs-caption">{t("copilot.contextEmpty")}</p>
        )}
      </section>

      <section className="cs-copilot__context-card">
        <h3 className="cs-subhead">{t("copilot.suggestionsTitle")}</h3>
        <div className="cs-copilot__quick cs-copilot__quick--col">
          {quickReplies.map((chip) => (
            <button
              key={`ctx-${chip}`}
              type="button"
              className="cs-chip"
              disabled={!prefs.opt_in || sending}
              onClick={() => void sendMessage(chip)}
            >
              {chip}
            </button>
          ))}
        </div>
      </section>

      <Link className="cs-link" to="/regulatory">
        {t("platformNav.chat")}
        <ArrowUpRight aria-hidden="true" focusable="false" size={14} />
      </Link>
    </aside>
  );

  return (
    <div className={`cs-copilot cs-copilot--${layout}`} data-copilot-mode={prefs.mode}>
      {layout === "workspace" ? (
        <>
          {listPane}
          {threadPane}
          {contextPane}
        </>
      ) : (
        threadPane
      )}
    </div>
  );
}
