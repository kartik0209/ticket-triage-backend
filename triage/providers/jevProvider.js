const { z } = require("zod");
const { postToOpenRouter } = require("./openRouterClient");
const { createOpenRouterProvider, openRouterConfigFromEnv, optional, configError } = require("./openRouterProvider");
const { buildDecisionRequest, buildSummaryMessages } = require("../prompt");
const { PRIORITIES } = require("../../utils/constants");

// Two models, each doing what it is best at, both through OpenRouter, in parallel:
//   - Jev (TypeSafe's decision model) picks the category and the priority. It
//     only chooses from our options and returns a confidence for each answer.
//   - A chat model (LLM_MODEL, e.g. openai/gpt-5-mini) writes the summary,
//     because Jev cannot write text.
// The combined answer goes through the same validation as any other provider.

const jevEnvSchema = z.object({
  // A pinned version, not the ~typesafe/jev-latest alias: the model id is part
  // of the cache key, and an alias that silently changes would let results from
  // an older model be reused as if the new one produced them.
  JEV_MODEL: optional(z.string().min(1).default("typesafe/jev-1.14")),
  // Answers less certain than this are not trusted: the ticket goes to needs_review
  JEV_MIN_CONFIDENCE: optional(z.coerce.number().min(0).max(1).default(0.5)),
});

/** Jev settings plus the shared OpenRouter ones; LLM_MODEL is the summary model. */
const jevConfigFromEnv = (env) => {
  const parsed = jevEnvSchema.safeParse(env);
  if (!parsed.success) throw configError("Invalid Jev configuration", parsed.error.issues);

  const { model: summaryModel, ...shared } = openRouterConfigFromEnv(env);
  return {
    ...shared,
    summaryModel,
    jevModel: parsed.data.JEV_MODEL,
    minConfidence: parsed.data.JEV_MIN_CONFIDENCE,
  };
};

const percent = (value) => `${Math.round(value * 100)}%`;
const isTooUnsure = (answer, minConfidence) => typeof answer.confidence === "number" && answer.confidence < minConfidence;

// Each reader returns { value } or { problem }

const readCategory = (answer, minConfidence) => {
  if (answer?.type === "refusal") return { problem: "Jev declined to answer the category question" };
  if (answer?.type !== "choice" || typeof answer.choice !== "string") return { problem: "Jev returned no usable category" };
  if (isTooUnsure(answer, minConfidence)) {
    return { problem: `Jev was only ${percent(answer.confidence)} confident about the category (best guess: ${answer.choice})` };
  }
  return { value: answer.choice };
};

// The most likely level, not the rounded average score: with 45% low and 45%
// high, the average says "medium", which neither reading supports. A tie goes
// to the more urgent level, the safer mistake for a support team.
const mostLikelyLevel = (answer) => {
  const entries = Object.entries(answer.probabilities || {});
  if (entries.length === 0) return Math.round(answer.score);

  let best = -1;
  let bestProbability = -1;
  for (const [index, probability] of entries) {
    const level = Number(index);
    if (probability > bestProbability || (probability === bestProbability && level > best)) {
      best = level;
      bestProbability = probability;
    }
  }
  return best;
};

const readPriority = (answer, minConfidence) => {
  if (answer?.type === "refusal") return { problem: "Jev declined to answer the priority question" };
  if (answer?.type !== "score" || typeof answer.score !== "number") return { problem: "Jev returned no usable priority" };

  const level = PRIORITIES[mostLikelyLevel(answer)];
  if (!level) return { problem: "Jev returned a priority outside the scale" };
  if (isTooUnsure(answer, minConfidence)) {
    return { problem: `Jev was only ${percent(answer.confidence)} confident about the priority (best guess: ${level})` };
  }
  return { value: level };
};

// Chat models sometimes wrap a plain-text answer in quotes despite being told not to
const cleanSummary = (text) => text.trim().replace(/^["“]([\s\S]*)["”]$/, "$1").trim();

const createJevProvider = ({
  apiKey,
  jevModel,
  summaryModel,
  minConfidence = 0.5,
  timeoutMs = 30_000,
  maxTokens,
  reasoningEffort,
  baseUrl,
  fetch = globalThis.fetch, // replaceable in tests
}) => {
  const summarizer = createOpenRouterProvider({ apiKey, model: summaryModel, timeoutMs, maxTokens, reasoningEffort, baseUrl, fetch });

  const decide = (ticket) =>
    postToOpenRouter({
      path: "/alpha/decisions",
      body: { model: jevModel, ...buildDecisionRequest(ticket) },
      apiKey,
      timeoutMs,
      baseUrl,
      fetch,
    });

  return {
    name: "jev",
    // Both models shape the result, so both are part of the cache key
    model: `${jevModel}+${summaryModel}`,

    async complete({ ticket }) {
      // If either call fails, the error is thrown and the whole ticket is retried later
      const [decision, summary] = await Promise.all([
        decide(ticket),
        summarizer.complete({ messages: buildSummaryMessages(ticket) }),
      ]);

      const category = readCategory(decision.answers?.category, minConfidence);
      const priority = readPriority(decision.answers?.priority, minConfidence);
      const problems = [category.problem, priority.problem].filter(Boolean);

      return {
        text: JSON.stringify({
          category: category.value ?? null,
          priority: priority.value ?? null,
          summary: cleanSummary(summary.text),
        }),
        // Set when Jev refused or was unsure: triageTicket treats the reply as unusable
        problem: problems.length ? problems.join("; ") : undefined,
        servedModel: `${decision.model || jevModel}+${summary.servedModel}`,
        usage: {
          inputTokens: (decision.usage?.input_tokens ?? 0) + (summary.usage?.inputTokens ?? 0),
          outputTokens: (decision.usage?.output_tokens ?? 0) + (summary.usage?.outputTokens ?? 0),
        },
      };
    },
  };
};

module.exports = { createJevProvider, jevConfigFromEnv };
