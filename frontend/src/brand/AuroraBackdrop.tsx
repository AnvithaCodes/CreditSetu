/**
 * Aurora: three blurred light sources (--aurora-1/2/3) drifting slowly behind glass. Pure
 * decoration (aria-hidden): text always sits on a glass card or on --bg, never on the light
 * itself. The drift is a CSS transform loop (src/motion/motion.css) that is paused while the
 * tab is hidden and removed under reduced motion.
 */
export function AuroraBackdrop({ fixed = false, className }: { fixed?: boolean; className?: string }) {
  return (
    <div className={["cs-aurora", fixed ? "cs-aurora--fixed" : "", className ?? ""].filter(Boolean).join(" ")} aria-hidden="true">
      <span className="cs-aurora__blob cs-aurora__blob--1" />
      <span className="cs-aurora__blob cs-aurora__blob--2" />
      <span className="cs-aurora__blob cs-aurora__blob--3" />
    </div>
  );
}
