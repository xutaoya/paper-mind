/** Batch incoming chunks according to the cost of the last visible update. */
export function getStreamingRenderInterval(
  lastRenderDurationMs: number,
): number {
  return Math.min(1000, Math.max(40, lastRenderDurationMs * 3));
}
