// The three ways a triage attempt can go wrong. Each one is handled differently:
//
//   InvalidOutputError       The model answered, but the answer is unusable (not JSON,
//                            missing fields, values outside the allowed lists).
//                            -> ask again straight away; after a few tries, needs_review.
//   TransientProviderError   The call itself failed in a way that may fix itself
//                            (timeout, rate limit, outage).
//                            -> the worker retries later, with a growing delay.
//   PermanentProviderError   The call failed in a way retrying will not fix
//                            (the provider rejected the request).
//                            -> the worker marks the ticket failed.

class TriageError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = this.constructor.name;
  }
}

class InvalidOutputError extends TriageError {}

class TransientProviderError extends TriageError {
  /**
   * @param {string} message
   * @param {{ retryAfterMs?: number, cause?: unknown }} [options]
   *   retryAfterMs: how long the provider asked us to wait (e.g. from a Retry-After header)
   */
  constructor(message, { retryAfterMs, cause } = {}) {
    super(message, { cause });
    this.retryAfterMs = retryAfterMs;
  }
}

class PermanentProviderError extends TriageError {}

module.exports = {
  TriageError,
  InvalidOutputError,
  TransientProviderError,
  PermanentProviderError,
};
