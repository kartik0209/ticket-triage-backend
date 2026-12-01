const { triageTicket } = require("../triage/triageTicket");
const { PROMPT_VERSION } = require("../triage/prompt");
const { TriageError, PermanentProviderError } = require("../triage/errors");
const { checkForDuplicate } = require("../duplicates/checkForDuplicate");
const { computeRetryDelayMs } = require("./backoff");
const queue = require("./queue");

/**
 * Takes one claimed ticket to its next state. Every path ends with the ticket
 * triaged, needs_review, failed, or back in pending with a retry time.
 * If this throws (e.g. the database is down), the ticket keeps its lease until
 * it expires, then another claim picks it up, so it is never lost.
 *
 * With an `embedder`, a duplicate check runs alongside triage. It never fails
 * the ticket, and it finishes before the claim ends, because its write is
 * fenced by the same lease as the final status.
 */
const processTicket = async (ticket, { provider, embedder = null, config, logger }) => {
  const log = logger.child({ ticketId: ticket.id, attempt: ticket.attempts });

  // A ticket whose lease keeps expiring (it hangs or crashes the worker) must not loop forever
  if (ticket.attempts > config.maxAttempts) {
    await queue.markFailed(ticket, `Gave up after ${config.maxAttempts} attempts (the ticket was never finished)`);
    log.warn("Ticket failed: too many attempts");
    return;
  }

  // Started now, awaited before any write that ends the claim (it never rejects)
  const duplicateCheck = embedder && !ticket.has_embedding
    ? checkForDuplicate(ticket, { embedder, config, log })
    : Promise.resolve(null);

  // Same text, same model, same prompt version already triaged: reuse it, no model call
  const cached = await queue.findCachedResult({
    contentHash: ticket.content_hash,
    model: provider.model,
    promptVersion: PROMPT_VERSION,
  });

  if (cached) {
    await duplicateCheck;
    const saved = await queue.markTriaged(ticket, {
      result: cached,
      source: "cache",
      model: provider.model,
      promptVersion: PROMPT_VERSION,
    });
    if (saved) log.info("Ticket triaged from cache, no model call", cached);
    else log.warn("Lease expired before the cached result was saved; another worker owns this ticket now");
    return;
  }

  // Usage tracking must never break triage, so a failed insert is only logged
  const recordCall = async (call) => {
    try {
      await queue.recordLlmCall({
        ticketId: ticket.id,
        provider: provider.name,
        model: provider.model,
        promptVersion: PROMPT_VERSION,
        call,
      });
    } catch (err) {
      log.warn("Could not record model call", { error: err.message });
    }
  };

  let outcome;
  try {
    outcome = await triageTicket(ticket, {
      provider,
      maxAttempts: config.maxOutputAttempts,
      onCall: recordCall,
    });
  } catch (err) {
    await duplicateCheck;
    await handleProviderError(ticket, err, { config, log });
    return;
  }

  await duplicateCheck;

  let saved;
  if (outcome.outcome === "triaged") {
    saved = await queue.markTriaged(ticket, {
      result: outcome.result,
      source: "llm",
      model: outcome.model,
      promptVersion: outcome.promptVersion,
    });
    if (saved) log.info("Ticket triaged", { ...outcome.result, modelAttempts: outcome.attempts });
  } else {
    saved = await queue.markNeedsReview(ticket, outcome.reason);
    if (saved) log.warn("Ticket needs manual review", { reason: outcome.reason });
  }

  if (!saved) {
    log.warn("Lease expired before the result was saved; another worker owns this ticket now, result discarded");
  }
};

const handleProviderError = async (ticket, err, { config, log }) => {
  // Anything that is not one of our errors is a bug: log it loudly, but still retry the ticket
  if (!(err instanceof TriageError)) {
    log.error("Unexpected error during triage", { error: err.message, stack: err.stack });
  }

  if (err instanceof PermanentProviderError) {
    await queue.markFailed(ticket, `The provider rejected the request: ${err.message}`);
    log.warn("Ticket failed: permanent provider error", { error: err.message });
    return;
  }

  if (ticket.attempts >= config.maxAttempts) {
    await queue.markFailed(ticket, `Gave up after ${ticket.attempts} attempts; last error: ${err.message}`);
    log.warn("Ticket failed: out of attempts", { error: err.message });
    return;
  }

  const delayMs = computeRetryDelayMs(ticket.attempts, {
    baseMs: config.retryBaseDelayMs,
    maxMs: config.retryMaxDelayMs,
    retryAfterMs: err.retryAfterMs,
  });
  await queue.scheduleRetry(ticket, delayMs, err.message);
  log.info("Temporary provider failure, will retry", { error: err.message, retryInMs: delayMs });
};

module.exports = { processTicket };
