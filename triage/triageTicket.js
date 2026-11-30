const { PROMPT_VERSION, buildMessages, buildRetryMessages } = require("./prompt");
const { parseTriageOutput, TRIAGE_JSON_SCHEMA } = require("./outputSchema");
const { InvalidOutputError, PermanentProviderError } = require("./errors");

const DEFAULT_MAX_ATTEMPTS = 3;

/**
 * Triages one ticket with the language model.
 *
 * - An unusable reply (not JSON, missing fields, values outside the allowed
 *   lists) is retried straight away, showing the model what was wrong, up to
 *   maxAttempts times in total. After that the outcome is needs_review.
 * - A provider failure (timeout, rate limit, outage, rejected request) is NOT
 *   retried here. It is thrown, so the worker can retry later with a delay, or
 *   give up if it is permanent.
 * - onCall(record) runs after every model call, successful or not, so usage can
 *   be tracked. It should not throw; the caller handles its own storage errors.
 *
 * Returns one of:
 *   { outcome: "triaged", result: { category, priority, summary }, attempts, model, promptVersion }
 *   { outcome: "needs_review", reason, attempts, model, promptVersion }
 * A result is only ever returned after it passed the output schema.
 */
const triageTicket = async (
  { subject, body },
  { provider, maxAttempts = DEFAULT_MAX_ATTEMPTS, onCall = async () => {} }
) => {
  const meta = { model: provider.model, promptVersion: PROMPT_VERSION };
  const baseMessages = buildMessages({ subject, body });
  let messages = baseMessages;
  let lastProblem = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const startedAt = Date.now();
    let reply;

    try {
      // Chat providers use `messages`; decision providers like Jev use `ticket` directly
      reply = await provider.complete({ messages, jsonSchema: TRIAGE_JSON_SCHEMA, ticket: { subject, body } });
    } catch (err) {
      await onCall({
        outcome: err instanceof PermanentProviderError ? "permanent_error" : "transient_error",
        latencyMs: Date.now() - startedAt,
        error: err.message,
      });
      throw err;
    }

    const call = {
      latencyMs: Date.now() - startedAt,
      servedModel: reply.servedModel,
      inputTokens: reply.usage?.inputTokens,
      outputTokens: reply.usage?.outputTokens,
    };

    try {
      // A provider can itself report that its answer is not trustworthy (e.g. Jev refused or was unsure)
      if (reply.problem) throw new InvalidOutputError(reply.problem);
      const result = parseTriageOutput(reply.text);
      await onCall({ ...call, outcome: "success" });
      return { outcome: "triaged", result, attempts: attempt, ...meta };
    } catch (err) {
      if (!(err instanceof InvalidOutputError)) throw err;

      lastProblem = err.message;
      await onCall({ ...call, outcome: "invalid_output", error: err.message });
      messages = buildRetryMessages(baseMessages, reply.text, err.message);
    }
  }

  return {
    outcome: "needs_review",
    reason: `The model's reply was unusable ${maxAttempts} time(s); last problem: ${lastProblem}`,
    attempts: maxAttempts,
    ...meta,
  };
};

module.exports = { triageTicket, DEFAULT_MAX_ATTEMPTS };
