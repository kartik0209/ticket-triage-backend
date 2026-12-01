const { ticketText } = require("./embedders");
const { PermanentProviderError } = require("../triage/errors");
const queue = require("../worker/queue");

/**
 * Best-effort duplicate check for one claimed ticket:
 *   1. embed the ticket's text,
 *   2. find the most similar earlier ticket from the same customer,
 *   3. store the embedding, plus a link when the similarity reaches the threshold.
 *
 * Never throws: duplicate detection is a bonus, so a failure here (embedding
 * service down, database hiccup) is logged and the ticket is triaged as usual.
 * A ticket whose check failed has no embedding yet, so it is checked again if
 * it is ever claimed again.
 *
 * Returns { duplicateOf, similarity }, or null when no duplicate was linked.
 */
const checkForDuplicate = async (ticket, { embedder, config, log }) => {
  const recordCall = async (call) => {
    try {
      await queue.recordLlmCall({ ticketId: ticket.id, provider: embedder.name, model: embedder.model, purpose: "embedding", call });
    } catch (err) {
      log.warn("Could not record embedding call", { error: err.message });
    }
  };

  const startedAt = Date.now();
  let embedding;
  try {
    const result = await embedder.embed(ticketText(ticket));
    embedding = result.embedding;
    await recordCall({ outcome: "success", inputTokens: result.usage?.inputTokens, latencyMs: Date.now() - startedAt });
  } catch (err) {
    await recordCall({
      outcome: err instanceof PermanentProviderError ? "permanent_error" : "transient_error",
      latencyMs: Date.now() - startedAt,
      error: err.message,
    });
    log.warn("Duplicate check skipped: could not embed the ticket", { error: err.message });
    return null;
  }

  if (!embedding) {
    log.info("Duplicate check skipped: no meaningful text to compare");
    return null;
  }

  try {
    const match = await queue.findMostSimilarEarlierTicket({
      ticketId: ticket.id,
      embedding,
      model: embedder.model,
      windowDays: config.duplicateWindowDays,
    });
    const isDuplicate = Boolean(match) && match.similarity >= config.duplicateThreshold;
    // Rounding can push a perfect match a hair above 1
    const similarity = isDuplicate ? Math.min(1, Math.round(match.similarity * 1000) / 1000) : null;

    await queue.saveDuplicateCheck(ticket, {
      embedding,
      model: embedder.model,
      duplicateOf: isDuplicate ? match.id : null,
      similarity,
    });

    if (isDuplicate) {
      log.info("Likely duplicate linked", { duplicateOf: match.id, similarity });
      return { duplicateOf: match.id, similarity };
    }
    return null;
  } catch (err) {
    log.warn("Duplicate check failed", { error: err.message });
    return null;
  }
};

module.exports = { checkForDuplicate };
