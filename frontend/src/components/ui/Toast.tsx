import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { forwardRef, type ReactNode } from "react";
import { m, presets, useReducedMotionSafe } from "../../motion";

export type ToastTone = "info" | "approve" | "refer" | "reject";

const ICONS = {
  info: Info,
  approve: CheckCircle2,
  refer: AlertTriangle,
  reject: XCircle,
} as const;

const DEFAULT_TITLES: Record<ToastTone, string> = {
  info: "Heads up",
  approve: "Application approved",
  refer: "Sent for review",
  reject: "Application declined",
};

export interface ToastProps {
  tone?: ToastTone;
  title?: ReactNode;
  children?: ReactNode;
  onDismiss?: () => void;
}

/**
 * Springs in from below (presets.toast, snappy spring) and fades out when removed inside an
 * <AnimatePresence>. Reduced motion: appears and disappears instantly.
 */
export const Toast = forwardRef<HTMLDivElement, ToastProps>(function Toast(
  { tone = "info", title, children, onDismiss },
  ref,
) {
  const Icon = ICONS[tone];
  const reduced = useReducedMotionSafe();
  return (
    <m.div
      ref={ref}
      className={`cs-toast cs-toast--${tone}`}
      role="status"
      variants={presets.toast}
      initial={reduced ? false : "hidden"}
      animate="shown"
      exit="exit"
    >
      <Icon className="cs-toast__icon" size={20} aria-hidden="true" focusable="false" />
      <div className="cs-toast__body">
        <p className="cs-toast__title">{title ?? DEFAULT_TITLES[tone]}</p>
        {children ? <p className="cs-toast__text">{children}</p> : null}
      </div>
      {onDismiss ? (
        <button className="cs-icon-btn" type="button" aria-label="Dismiss notification" onClick={onDismiss}>
          <X aria-hidden="true" focusable="false" size={18} />
        </button>
      ) : null}
    </m.div>
  );
});
