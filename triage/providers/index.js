const { createFakeProvider } = require("./fakeProvider");

// Every provider has the same shape:
//   name     "fake", "openrouter", ...
//   model    the model id; part of the cache key
//   complete({ messages, jsonSchema }) -> { text, servedModel, usage: { inputTokens, outputTokens } }
//            throws TransientProviderError or PermanentProviderError on failure
//
// LLM_PROVIDER picks one. "fake" is the default, so nothing needs an API key.
const PROVIDERS = {
  // The fake ignores LLM_MODEL on purpose: its results must never be cached
  // under a real model's name and later served as if that model produced them.
  fake: (env) => createFakeProvider({ latencyMs: Number(env.FAKE_LATENCY_MS) || 0 }),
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
