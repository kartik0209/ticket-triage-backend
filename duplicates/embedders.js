const crypto = require("crypto");
const { z } = require("zod");
const { postToOpenRouter, DEFAULT_BASE_URL } = require("../triage/providers/openRouterClient");
const { TransientProviderError } = require("../triage/errors");

// An embedder turns text into a vector: a list of numbers where texts with
// similar meaning get similar vectors. Every embedder has the same shape:
//   name    "fake" or "openrouter"
//   model   the model id; tickets are only compared with embeddings from the same model
//   embed(text) -> { embedding: number[] | null, usage: { inputTokens } }
//                  throws TransientProviderError / PermanentProviderError on failure

// Embedding models accept a few thousand tokens; tickets are shorter than this anyway
const MAX_INPUT_CHARS = 8000;

/** The text that represents a ticket for duplicate detection. */
const ticketText = ({ subject, body }) =>
  `${subject}\n${body}`.normalize("NFC").replace(/[ \t]+/g, " ").trim().slice(0, MAX_INPUT_CHARS);

// --- Fake embedder: no API key, deterministic -------------------------------

const FAKE_MODEL = "fake-hashed-words-v1";
const FAKE_DIMENSIONS = 256;
const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "can", "do", "for", "from", "have", "hi", "hello", "i", "in", "is",
  "it", "me", "my", "of", "on", "or", "our", "please", "so", "that", "the", "this", "to", "was", "we", "with", "you", "your",
]);

const words = (text) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word));

/**
 * "Feature hashing": each meaningful word adds +1 or -1 at a position chosen by
 * its hash, then the vector is scaled to length 1. Texts that share most of
 * their words get a high cosine similarity. Unlike a real model it does not
 * understand meaning, so it only spots near-identical wording.
 */
const fakeEmbedding = (text) => {
  const vector = new Array(FAKE_DIMENSIONS).fill(0);
  for (const word of words(text)) {
    const hash = crypto.createHash("md5").update(word).digest();
    vector[hash.readUInt16BE(0) % FAKE_DIMENSIONS] += hash[2] & 1 ? 1 : -1;
  }
  const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  // Nothing meaningful to compare (e.g. only stop words): no embedding
  return length === 0 ? null : vector.map((value) => value / length);
};

const createFakeEmbedder = () => ({
  name: "fake",
  model: FAKE_MODEL,
  async embed(text) {
    // Lets tests and demos show that a failed embedding never blocks triage
    if (text.includes("[[fake:no-embedding]]")) {
      throw new TransientProviderError("the embedding service is unavailable (simulated)");
    }
    return { embedding: fakeEmbedding(text), usage: { inputTokens: Math.ceil(text.length / 4) } };
  },
});

// --- OpenRouter embedder ------------------------------------------------------

const createOpenRouterEmbedder = ({ apiKey, model, timeoutMs = 30_000, baseUrl = DEFAULT_BASE_URL, fetch = globalThis.fetch }) => ({
  name: "openrouter",
  model,
  async embed(text) {
    const data = await postToOpenRouter({ path: "/v1/embeddings", body: { model, input: text }, apiKey, timeoutMs, baseUrl, fetch });
    const embedding = data.data?.[0]?.embedding;
    if (!Array.isArray(embedding) || embedding.length === 0 || !embedding.every(Number.isFinite)) {
      throw new TransientProviderError("OpenRouter returned no usable embedding");
    }
    return { embedding, usage: { inputTokens: data.usage?.prompt_tokens } };
  },
});

// --- Choosing one from the environment -----------------------------------------

const blankToUndefined = (value) => (value === "" ? undefined : value);

const envSchema = z.object({
  DUPLICATE_DETECTION: z.preprocess(blankToUndefined, z.enum(["true", "false"]).default("true")),
  OPENROUTER_EMBEDDING_MODEL: z.preprocess(blankToUndefined, z.string().min(1).default("qwen/qwen3-embedding-8b")),
  OPENROUTER_API_KEY: z.preprocess(blankToUndefined, z.string().optional()),
  LLM_TIMEOUT_MS: z.preprocess(blankToUndefined, z.coerce.number().int().min(1000).max(300_000).default(30_000)),
  OPENROUTER_BASE_URL: z.preprocess(blankToUndefined, z.url().default(DEFAULT_BASE_URL)),
});

/**
 * Follows LLM_PROVIDER: the fake model gets the fake embedder (no key needed),
 * the real providers use an OpenRouter embedding model (OPENROUTER_EMBEDDING_MODEL).
 * Returns null when DUPLICATE_DETECTION=false.
 */
const createEmbedder = (env = process.env) => {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid duplicate detection configuration: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
  }
  const settings = parsed.data;
  if (settings.DUPLICATE_DETECTION === "false") return null;

  const provider = (env.LLM_PROVIDER || "fake").trim().toLowerCase();
  if (provider === "fake") return createFakeEmbedder();

  if (!settings.OPENROUTER_API_KEY) {
    throw new Error("Invalid duplicate detection configuration: OPENROUTER_API_KEY is required (or set DUPLICATE_DETECTION=false)");
  }
  return createOpenRouterEmbedder({
    apiKey: settings.OPENROUTER_API_KEY,
    model: settings.OPENROUTER_EMBEDDING_MODEL,
    timeoutMs: settings.LLM_TIMEOUT_MS,
    baseUrl: settings.OPENROUTER_BASE_URL,
  });
};

module.exports = {
  ticketText,
  fakeEmbedding,
  createFakeEmbedder,
  createOpenRouterEmbedder,
  createEmbedder,
  FAKE_MODEL,
};
