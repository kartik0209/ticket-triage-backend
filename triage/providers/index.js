const { createFakeProvider } = require("./fakeProvider");
const { createOpenRouterProvider, openRouterConfigFromEnv } = require("./openRouterProvider");
const { createJevProvider, jevConfigFromEnv } = require("./jevProvider");

// Every provider has the same shape:
//   name     "fake", "openrouter", "jev"
//   model    the model id(s); part of the cache key
//   complete({ messages, jsonSchema, ticket })
//            -> { text, servedModel, usage: { inputTokens, outputTokens }, problem? }
//            `problem` (optional) means "my answer is not trustworthy", e.g. Jev refused
//            throws TransientProviderError or PermanentProviderError on failure
//
// LLM_PROVIDER picks one:
//   fake        keyword classifier, no API key (default)
//   openrouter  one chat model (LLM_MODEL) decides category, priority and summary
//   jev         Jev decides category and priority; LLM_MODEL writes the summary
const PROVIDERS = {
  // The fake ignores LLM_MODEL on purpose: its results must never be cached
  // under a real model's name and later served as if that model produced them.
  fake: (env) => createFakeProvider({ latencyMs: Number(env.FAKE_LATENCY_MS) || 0 }),
  // These fail at startup, with a clear message, if the key or a model is missing
  openrouter: (env) => createOpenRouterProvider(openRouterConfigFromEnv(env)),
  jev: (env) => createJevProvider(jevConfigFromEnv(env)),
};

const createProvider = (env = process.env) => {
  const name = (env.LLM_PROVIDER || "fake").trim().toLowerCase();
  const factory = PROVIDERS[name];

  if (!factory) {
    throw new Error(`Unknown LLM_PROVIDER "${name}". Use one of: ${Object.keys(PROVIDERS).join(", ")}`);
  }

  return factory(env);
};

module.exports = { createProvider };
