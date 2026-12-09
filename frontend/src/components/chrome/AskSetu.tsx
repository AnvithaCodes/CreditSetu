import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { Sparkles } from "lucide-react";
import type { Role } from "../../auth";
import { Drawer, Skeleton } from "../ui";
import type { AskMode } from "../assistant/AskSetuPanel";

const AskSetuPanel = lazy(() => import("../assistant/AskSetuPanel").then((m) => ({ default: m.AskSetuPanel })));

/** Never on the public pages and sign-in, nor where the assistant is already the page. */
const HIDDEN_ON = new Set(["/", "/login", "/register", "/forgot-password", "/staff", "/welcome", "/demo", "/copilot", "/help", "/regulatory"]);

/** Anything may open the assistant (the sidebar help card does) by dispatching this event. */
export const ASK_SETU_EVENT = "cs:ask-setu";

const NARROW = "(max-width: 768px)";
const TEXT_ENTRY =
  'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="button"]):not([type="submit"]), textarea, select, [contenteditable="true"]';

/** Applicants ask about their result or the rules; staff accounts get the rules. */
export function askModes(role: Role): AskMode[] {
  return role === "applicant" ? ["result", "rules"] : ["rules"];
}

/**
 * The Ask Setu launcher: one floating button for the assistant (replaces the separate
 * "Regulatory chat" button and the Copilot launcher). It shows its label at the top of a page
 * on wide screens and collapses to an icon once the page scrolls or on phones; on phones it
 * hides while a text field has focus, so it never covers what is being typed.
 */
export function AskSetu({ role }: { role: Role }) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const modes = askModes(role);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<AskMode>(modes[0]);
  const [scrolled, setScrolled] = useState(false);
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia?.(NARROW).matches);
  const [typing, setTyping] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 80);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    const media = window.matchMedia?.(NARROW);
    const onMedia = () => setNarrow(Boolean(media?.matches));
    media?.addEventListener?.("change", onMedia);
    const isText = (node: EventTarget | null) => node instanceof Element && node.matches(TEXT_ENTRY);
    const onFocusIn = (event: FocusEvent) => setTyping(isText(event.target));
    const onFocusOut = () => window.setTimeout(() => setTyping(isText(document.activeElement)), 0);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      window.removeEventListener("scroll", onScroll);
      media?.removeEventListener?.("change", onMedia);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    const onAsk = () => setOpen(true);
    window.addEventListener(ASK_SETU_EVENT, onAsk);
    return () => window.removeEventListener(ASK_SETU_EVENT, onAsk);
  }, []);

  if (HIDDEN_ON.has(pathname)) return null;
  const collapsed = narrow || scrolled;
  const name = t("askSetu.name");

  return (
    <>
      {!open && !(narrow && typing) ? (
        <button
          type="button"
          className={`cs-asksetu${collapsed ? " cs-asksetu--icon" : ""}`}
          aria-label={name}
          title={name}
          aria-haspopup="dialog"
          data-collapsed={collapsed ? "true" : "false"}
          onClick={() => setOpen(true)}
        >
          <Sparkles aria-hidden="true" focusable="false" size={22} />
          <span className="cs-asksetu__label">{name}</span>
        </button>
      ) : null}
      <Drawer open={open} onClose={() => setOpen(false)} title={name}>
        {open ? (
          <Suspense fallback={<Skeleton height={240} />}>
            <AskSetuPanel modes={modes} mode={mode} onModeChange={setMode} layout="drawer" onCloseDrawer={() => setOpen(false)} />
          </Suspense>
        ) : null}
      </Drawer>
    </>
  );
}
