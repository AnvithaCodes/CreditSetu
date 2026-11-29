/**
 * Honest-estimate helpers for the applicant dashboard.
 *
 * The dashboard never shows one exact percentage: it picks the reliability bin
 * that contains the model's estimate and reports a 95% Wilson interval for that
 * bin instead. Bins and their sample sizes come from /model-card.
 */

/** A reliability bin from the model card: where predictions landed, and what happened. */
export interface ReliabilityBin {
  mean_predicted: number;
  observed: number;
  n: number;
}

/**
 * Wilson score interval for a binomial proportion. Works for non-integer
 * "successes" too, because the model card gives rates rather than counts.
 *
 * @param rate proportion in [0, 1] (e.g. 0.72)
 * @param n number of test cases behind the rate
 * @param z quantile for the two-sided interval (1.96 = 95%)
 * @returns [low, high] clamped to [0, 1]
 */
export function wilsonInterval(rate: number, n: number, z = 1.96): [number, number] {
  if (!Number.isFinite(rate) || !Number.isFinite(n) || n <= 0) return [0, 1];
  const p = Math.min(1, Math.max(0, rate));
  const z2 = z * z;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const denom = 1 + z2 / n;
  return [
    Math.max(0, (centre - margin) / denom),
    Math.min(1, (centre + margin) / denom),
  ];
}

/**
 * The bin containing `estimate`. The model card exposes one mean per bin, so
 * "containing" means the closest mean — bins are read as a partition of the
 * probability axis around their own centre.
 */
export function binContaining(bins: readonly ReliabilityBin[], estimate: number): ReliabilityBin | null {
  if (bins.length === 0) return null;
  let best = bins[0];
  let bestDistance = Math.abs(best.mean_predicted - estimate);
  for (const bin of bins.slice(1)) {
    const distance = Math.abs(bin.mean_predicted - estimate);
    if (distance < bestDistance) {
      best = bin;
      bestDistance = distance;
    }
  }
  return best;
}

export interface EstimateRange {
  /** Point estimate the range is centred on (the bin's predicted rate). */
  estimate: number;
  low: number;
  high: number;
  /** Test cases behind the bin. */
  n: number;
}

/**
 * The range an applicant is shown: a 95% Wilson interval in the reliability bin
 * that contains their estimate. `null` when the model card has no bins yet.
 */
export function estimateRange(
  bins: readonly ReliabilityBin[],
  estimate: number,
): EstimateRange | null {
  const bin = binContaining(bins, estimate);
  if (!bin) return null;
  const [low, high] = wilsonInterval(bin.mean_predicted, bin.n);
  return { estimate: bin.mean_predicted, low, high, n: bin.n };
}

/** Does `[low, high]` straddle a decision threshold? */
export function overlapsThreshold(low: number, high: number, threshold: number): boolean {
  return low <= threshold && high >= threshold;
}
