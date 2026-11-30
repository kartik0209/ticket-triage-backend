const { z } = require("zod");
const { postToOpenRouter, parseRetryAfterMs, DEFAULT_BASE_URL } = require("./openRouterClient");

// Calls a chat model (e.g. openai/gpt-5-mini) through OpenRouter's
// OpenAI-compatible chat completions API, using Node's built-in fetch.

const optional = (schema) => z.preprocess((value) => (value === "" ? undefined : value), schema);

const envSchema = z.object({
  OPENROUTER_API_KEY: optional(z.string({ error: "OPENROUTER_API_KEY is required when using OpenRouter" }).min(1)),
  LLM_MODEL: optional(z.string({ error: "LLM_MODEL is required when using OpenRouter (e.g. openai/gpt-5-mini)" }).min(1)),
  LLM_TIMEOUT_MS: optional(z.coerce.number().int().min(1000).max(300_000).default(30_000)),
  LLM_MAX_TOKENS: optional(z.coerce.number().int().min(100).max(32_000).default(2000)),
  // How much a reasoning model "thinks" before answering. Classification needs little.
  // "none" leaves the setting out, for models that do not support it.
  LLM_REASONING_EFFORT: optional(z.enum(["none", "minimal", "low", "medium", "high"]).default("low")),
  OPENROUTER_BASE_URL: optional(z.url().default(DEFAULT_BASE_URL)),
});

const configError = (prefix, issues) => new Error(`${prefix}: ${issues.map((issue) => issue.message).join("; ")}`);

/** Reads the OpenRouter settings from the environment; throws one clear error if any are missing or invalid. */
const openRouterConfigFromEnv = (env) => {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) throw configError("Invalid OpenRouter configuration", parsed.error.issues);

  const settings = parsed.data;
  return {
    apiKey: settings.OPENROUTER_API_KEY,
    model: settings.LLM_MODEL,
    timeoutMs: settings.LLM_TIMEOUT_MS,
    maxTokens: settings.LLM_MAX_TOKENS,
    reasoningEffort: settings.LLM_REASONING_EFFORT === "none" ? undefined : settings.LLM_REASONING_EFFORT,
    baseUrl: settings.OPENROUTER_BASE_URL,
  };
};

const createOpenRouterProvider = ({
  apiKey,
  model,
  timeoutMs = 30_000,
  maxTokens = 2000,
  reasoningEffort, // no default here: undefined means "do not send it" (openRouterConfigFromEnv defaults to "low")
  baseUrl = DEFAULT_BASE_URL,
  fetch = globalThis.fetch, // replaceable in tests
}) => ({
  name: "openrouter",
  model,

  /**
   * With jsonSchema: strict structured output. Without: a plain text reply
   * (used for the summary-only call next to Jev).
   */
  async complete({ messages, jsonSchema }) {
    const body = {
      model,
      messages,
      max_tokens: maxTokens, // includes reasoning tokens, so leave room beyond the short answer
      ...(reasoningEffort && { reasoning: { effort: reasoningEffort } }),
      ...(jsonSchema && {
        response_format: {
          type: "json_schema",
          json_schema: { name: "ticket_triage", strict: true, schema: jsonSchema },
        },
        // Only route to backends that actually honor response_format
        provider: { require_parameters: true },
      }),
    };

    const data = await postToOpenRouter({ path: "/v1/chat/completions", body, apiKey, timeoutMs, baseUrl, fetch });
    const choice = data.choices?.[0];

    return {
      // An empty or refused answer comes back as "", which validation rejects and retries
      text: typeof choice?.message?.content === "string" ? choice.message.content : "",
      servedModel: data.model || model,
      finishReason: choice?.finish_reason,
      usage: {
        inputTokens: data.usage?.prompt_tokens,
        outputTokens: data.usage?.completion_tokens,
      },
    };
  },
});

module.exports = { createOpenRouterProvider, openRouterConfigFromEnv, parseRetryAfterMs, optional, configError };
