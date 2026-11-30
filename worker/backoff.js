/**
 * How long to wait before trying a ticket again after a temporary provider
 * failure (timeout, rate limit, outage).
 *
 * - Exponential: base, 2x base, 4x base, ... capped at maxMs, so a struggling
 *   provider gets more breathing room with each failure.
 * - "Equal jitter": half the delay is fixed and half is random, so tickets
 *   that failed together (e.g. during an outage) do not all retry at the same
 *   moment and knock the provider over again.
 * - If the provider said how long to wait (Retry-After), wait at least that long.
 *
 * @param {number} attempt  1 for the first failure, 2 for the second, ...
 */
const computeRetryDelayMs = (attempt, { baseMs, maxMs, retryAfterMs = 0, random = Math.random }) => {
  const exponential = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
  const jittered = exponential / 2 + random() * (exponential / 2);
  return Math.round(Math.max(jittered, retryAfterMs || 0));
};

module.exports = { computeRetryDelayMs };
