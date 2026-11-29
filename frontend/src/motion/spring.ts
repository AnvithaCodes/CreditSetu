/**
 * Closed-form damped spring (unit mass, from 0 to 1), for code that draws its own frames
 * (the BandGauge needle). Stiffness and damping come from tokens (SPRING, --spring-*), so the
 * gauge moves exactly like Framer's springs elsewhere.
 */
export function springAt(seconds: number, spring: { stiffness: number; damping: number }): number {
  if (seconds <= 0) return 0;
  const w0 = Math.sqrt(spring.stiffness);
  const zeta = spring.damping / (2 * w0);
  if (zeta >= 1) {
    // Critically or over-damped: no overshoot.
    return 1 - Math.exp(-w0 * seconds) * (1 + w0 * seconds);
  }
  const wd = w0 * Math.sqrt(1 - zeta * zeta);
  const decay = Math.exp(-zeta * w0 * seconds);
  return 1 - decay * (Math.cos(wd * seconds) + (zeta / Math.sqrt(1 - zeta * zeta)) * Math.sin(wd * seconds));
}
