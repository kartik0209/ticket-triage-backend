const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  ticketText,
  fakeEmbedding,
  createFakeEmbedder,
  createOpenRouterEmbedder,
  createEmbedder,
  FAKE_MODEL,
} = require("../../duplicates/embedders");
const { TransientProviderError, PermanentProviderError } = require("../../triage/errors");

const cosine = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0); // vectors have length 1

describe("ticketText", () => {
  it("joins subject and body, tidies spaces, and caps the length", () => {
    assert.equal(ticketText({ subject: " Charged  twice ", body: "Refund   please" }), "Charged twice \nRefund please");
    assert.equal(ticketText({ subject: "s", body: "x".repeat(20_000) }).length, 8000);
  });
});

describe("fake embedder", () => {
  const original = "Charged twice\nI was charged twice for my March invoice, please refund the extra payment.";

  it("is deterministic and returns a vector of length 1", () => {
    const a = fakeEmbedding(original);
    assert.deepEqual(a, fakeEmbedding(original));
    assert.ok(Math.abs(cosine(a, a) - 1) < 1e-9);
  });

  it("scores the same wording (different case and punctuation) as identical", () => {
    const copy = "CHARGED TWICE!\nI was charged twice for my March invoice. Please refund the extra payment!!";
    assert.ok(cosine(fakeEmbedding(original), fakeEmbedding(copy)) > 0.99);
  });

  it("scores a lightly edited follow-up above the 0.8 threshold", () => {
    const followUp = "Charged twice\nI was charged twice for my March invoice, please refund the extra payment today.";
    assert.ok(cosine(fakeEmbedding(original), fakeEmbedding(followUp)) >= 0.8);
  });

  it("scores unrelated tickets far below the threshold", () => {
    const other = "Dark mode\nIt would be nice to have a dark mode in the app.";
    assert.ok(cosine(fakeEmbedding(original), fakeEmbedding(other)) < 0.3);
  });

  it("returns no embedding when there is nothing meaningful to compare", () => {
    assert.equal(fakeEmbedding("hi, please, the"), null);
  });

  it("[[fake:no-embedding]] simulates an embedding outage", async () => {
    await assert.rejects(createFakeEmbedder().embed("Refund [[fake:no-embedding]]"), TransientProviderError);
  });
});

describe("OpenRouter embedder (fetch mocked)", () => {
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const embedderReturning = (response) => {
    const requests = [];
    const fetch = async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization });
      return response;
    };
    return { embedder: createOpenRouterEmbedder({ apiKey: "sk-or-test", model: "qwen/qwen3-embedding-8b", fetch }), requests };
  };

  it("posts the text to /v1/embeddings and returns the vector and token usage", async () => {
    const { embedder, requests } = embedderReturning(json(200, { data: [{ embedding: [0.1, 0.2, 0.3] }], usage: { prompt_tokens: 21 } }));
    const result = await embedder.embed("Charged twice");

    assert.equal(requests[0].url, "https://openrouter.ai/api/v1/embeddings");
    assert.deepEqual(requests[0].body, { model: "qwen/qwen3-embedding-8b", input: "Charged twice" });
    assert.equal(requests[0].auth, "Bearer sk-or-test");
    assert.deepEqual(result, { embedding: [0.1, 0.2, 0.3], usage: { inputTokens: 21 } });
  });

  it("treats a reply without a usable vector as a temporary failure", async () => {
    const { embedder } = embedderReturning(json(200, { data: [] }));
    await assert.rejects(embedder.embed("x"), TransientProviderError);
  });

  it("maps HTTP failures like every other OpenRouter call", async () => {
    await assert.rejects(embedderReturning(json(503, { error: { message: "down" } })).embedder.embed("x"), TransientProviderError);
    await assert.rejects(embedderReturning(json(400, { error: { message: "bad" } })).embedder.embed("x"), PermanentProviderError);
  });
});

describe("createEmbedder", () => {
  it("uses the fake embedder with the fake model, no key needed", () => {
    assert.equal(createEmbedder({}).model, FAKE_MODEL);
    assert.equal(createEmbedder({ LLM_PROVIDER: "fake" }).name, "fake");
  });

  it("uses OpenRouter with qwen3-embedding-8b by default for real providers", () => {
    for (const provider of ["openrouter", "jev"]) {
      const embedder = createEmbedder({ LLM_PROVIDER: provider, OPENROUTER_API_KEY: "k" });
      assert.equal(embedder.name, "openrouter");
      assert.equal(embedder.model, "qwen/qwen3-embedding-8b");
    }
    assert.equal(createEmbedder({ LLM_PROVIDER: "jev", OPENROUTER_API_KEY: "k", OPENROUTER_EMBEDDING_MODEL: "x/y" }).model, "x/y");
  });

  it("can be turned off, and fails fast without a key for real providers", () => {
    assert.equal(createEmbedder({ DUPLICATE_DETECTION: "false" }), null);
    assert.throws(() => createEmbedder({ LLM_PROVIDER: "jev" }), /OPENROUTER_API_KEY is required/);
    assert.throws(() => createEmbedder({ DUPLICATE_DETECTION: "maybe" }), /Invalid duplicate detection configuration/);
  });
});
