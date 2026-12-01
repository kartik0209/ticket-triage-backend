const { describe, it, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const queue = require("../../worker/queue");
const { checkForDuplicate } = require("../../duplicates/checkForDuplicate");
const { processTicket } = require("../../worker/processTicket");
const { createFakeEmbedder } = require("../../duplicates/embedders");
const { TransientProviderError } = require("../../triage/errors");
const { stubProvider, VALID_REPLY } = require("../helpers/stubProvider");

// The database calls are mocked; the integration tests cover the real SQL.

const config = {
  maxAttempts: 5,
  maxOutputAttempts: 3,
  retryBaseDelayMs: 1000,
  retryMaxDelayMs: 60_000,
  duplicateThreshold: 0.8,
  duplicateWindowDays: 14,
};
const silentLogger = { child: () => silentLogger, info() {}, warn() {}, error() {} };
const ticket = (overrides = {}) => ({
  id: "ticket-2",
  subject: "Charged twice",
  body: "I was charged twice for my March invoice, please refund me.",
  content_hash: "hash-2",
  attempts: 1,
  lock_token: "token-2",
  has_embedding: false,
  ...overrides,
});
const embedderReturning = (embedding) => ({ name: "test", model: "test-embed", embed: async () => ({ embedding, usage: { inputTokens: 12 } }) });
const failingEmbedder = { name: "test", model: "test-embed", embed: async () => { throw new TransientProviderError("embedding service down"); } };

let q;
beforeEach(() => {
  q = {
    findMostSimilarEarlierTicket: mock.method(queue, "findMostSimilarEarlierTicket", async () => null),
    saveDuplicateCheck: mock.method(queue, "saveDuplicateCheck", async () => true),
    recordLlmCall: mock.method(queue, "recordLlmCall", async () => {}),
    findCachedResult: mock.method(queue, "findCachedResult", async () => null),
    markTriaged: mock.method(queue, "markTriaged", async () => true),
    markNeedsReview: mock.method(queue, "markNeedsReview", async () => true),
    markFailed: mock.method(queue, "markFailed", async () => true),
    scheduleRetry: mock.method(queue, "scheduleRetry", async () => true),
  };
});
afterEach(() => mock.restoreAll());

const check = (t, embedder) => checkForDuplicate(t, { embedder, config, log: silentLogger });
const args = (fn, call = 0) => fn.mock.calls[call].arguments;

describe("checkForDuplicate", () => {
  it("links the ticket when the most similar earlier ticket reaches the threshold", async () => {
    q.findMostSimilarEarlierTicket.mock.mockImplementation(async () => ({ id: "ticket-1", similarity: 0.8912 }));
    const result = await check(ticket(), embedderReturning([0.6, 0.8]));

    assert.deepEqual(result, { duplicateOf: "ticket-1", similarity: 0.891 });
    assert.deepEqual(args(q.findMostSimilarEarlierTicket)[0], { ticketId: "ticket-2", embedding: [0.6, 0.8], model: "test-embed", windowDays: 14 });
    assert.deepEqual(args(q.saveDuplicateCheck)[1], { embedding: [0.6, 0.8], model: "test-embed", duplicateOf: "ticket-1", similarity: 0.891 });
  });

  it("stores the embedding without a link when the best match is below the threshold", async () => {
    q.findMostSimilarEarlierTicket.mock.mockImplementation(async () => ({ id: "ticket-1", similarity: 0.6 }));
    assert.equal(await check(ticket(), embedderReturning([1, 0])), null);
    assert.deepEqual(args(q.saveDuplicateCheck)[1], { embedding: [1, 0], model: "test-embed", duplicateOf: null, similarity: null });
  });

  it("stores the embedding when there is no earlier ticket at all", async () => {
    assert.equal(await check(ticket(), embedderReturning([1, 0])), null);
    assert.equal(q.saveDuplicateCheck.mock.callCount(), 1);
  });

  it("never lets a perfect match exceed similarity 1", async () => {
    q.findMostSimilarEarlierTicket.mock.mockImplementation(async () => ({ id: "ticket-1", similarity: 1.0000002 }));
    assert.equal((await check(ticket(), embedderReturning([1, 0]))).similarity, 1);
  });

  it("records the embedding call for usage tracking", async () => {
    await check(ticket(), embedderReturning([1, 0]));
    const recorded = args(q.recordLlmCall)[0];
    assert.equal(recorded.purpose, "embedding");
    assert.equal(recorded.call.outcome, "success");
    assert.equal(recorded.call.inputTokens, 12);
  });

  it("an embedding failure is recorded and skipped, never thrown", async () => {
    assert.equal(await check(ticket(), failingEmbedder), null);
    assert.equal(q.saveDuplicateCheck.mock.callCount(), 0);
    assert.equal(args(q.recordLlmCall)[0].call.outcome, "transient_error");
  });

  it("a database failure during the check is skipped, never thrown", async () => {
    q.findMostSimilarEarlierTicket.mock.mockImplementation(async () => {
      throw new Error("connection lost");
    });
    assert.equal(await check(ticket(), embedderReturning([1, 0])), null);
  });

  it("a ticket with nothing meaningful to embed is skipped", async () => {
    assert.equal(await check(ticket(), embedderReturning(null)), null);
    assert.equal(q.findMostSimilarEarlierTicket.mock.callCount(), 0);
  });
});

describe("processTicket with duplicate detection", () => {
  const run = (t, embedder, provider = stubProvider([VALID_REPLY])) =>
    processTicket(t, { provider, embedder, config, logger: silentLogger });

  it("saves the duplicate check before the claim ends (both use the same lease)", async () => {
    const order = [];
    q.saveDuplicateCheck.mock.mockImplementation(async () => { order.push("duplicate check"); return true; });
    q.markTriaged.mock.mockImplementation(async () => { order.push("triaged"); return true; });

    await run(ticket(), createFakeEmbedder());
    assert.deepEqual(order, ["duplicate check", "triaged"]);
  });

  it("an embedding outage does not stop the ticket being triaged", async () => {
    await run(ticket(), failingEmbedder);
    assert.equal(q.markTriaged.mock.callCount(), 1);
    assert.equal(q.saveDuplicateCheck.mock.callCount(), 0);
  });

  it("is skipped for a ticket already checked on an earlier attempt, and when turned off", async () => {
    await run(ticket({ has_embedding: true }), createFakeEmbedder());
    await run(ticket(), null);
    assert.equal(q.saveDuplicateCheck.mock.callCount(), 0);
    assert.equal(q.markTriaged.mock.callCount(), 2);
  });

  it("also finishes before a provider failure puts the ticket back in the queue", async () => {
    const order = [];
    q.saveDuplicateCheck.mock.mockImplementation(async () => { order.push("duplicate check"); return true; });
    q.scheduleRetry.mock.mockImplementation(async () => { order.push("retry"); return true; });

    await run(ticket(), createFakeEmbedder(), stubProvider([new TransientProviderError("503")]));
    assert.deepEqual(order, ["duplicate check", "retry"]);
  });
});
