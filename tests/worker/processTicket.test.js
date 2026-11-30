const { describe, it, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const queue = require("../../worker/queue");
const { processTicket } = require("../../worker/processTicket");
const { PROMPT_VERSION } = require("../../triage/prompt");
const { TransientProviderError, PermanentProviderError } = require("../../triage/errors");
const { stubProvider, VALID_REPLY } = require("../helpers/stubProvider");

// processTicket decides what happens to a claimed ticket. The database calls in
// worker/queue.js are replaced with mocks, so these tests need no database.

const config = { maxAttempts: 5, maxOutputAttempts: 3, retryBaseDelayMs: 1000, retryMaxDelayMs: 60_000 };
const silentLogger = { child: () => silentLogger, info() {}, warn() {}, error() {} };
const claimed = (overrides = {}) => ({
  id: "ticket-1",
  subject: "Charged twice",
  body: "Please refund me.",
  content_hash: "hash-1",
  attempts: 1,
  lock_token: "token-1",
  ...overrides,
});
const CACHED = { category: "account", priority: "low", summary: "From the cache." };

let q;
beforeEach(() => {
  q = {
    findCachedResult: mock.method(queue, "findCachedResult", async () => null),
    markTriaged: mock.method(queue, "markTriaged", async () => true),
    markNeedsReview: mock.method(queue, "markNeedsReview", async () => true),
    markFailed: mock.method(queue, "markFailed", async () => true),
    scheduleRetry: mock.method(queue, "scheduleRetry", async () => true),
    recordLlmCall: mock.method(queue, "recordLlmCall", async () => {}),
  };
});
afterEach(() => mock.restoreAll());

const run = (ticket, provider) => processTicket(ticket, { provider, config, logger: silentLogger });
const firstCallArgs = (fn) => fn.mock.calls[0].arguments;
const callCount = (fn) => fn.mock.callCount();

describe("processTicket: cache", () => {
  it("a cache hit is saved with source 'cache' and the model is never called", async () => {
    q.findCachedResult.mock.mockImplementation(async () => CACHED);
    const provider = stubProvider([]);

    await run(claimed(), provider);

    assert.deepEqual(firstCallArgs(q.findCachedResult)[0], {
      contentHash: "hash-1",
      model: "stub-model",
      promptVersion: PROMPT_VERSION,
    });
    assert.equal(provider.requests.length, 0);
    assert.equal(callCount(q.recordLlmCall), 0);
    const [, saved] = firstCallArgs(q.markTriaged);
    assert.deepEqual(saved, { result: CACHED, source: "cache", model: "stub-model", promptVersion: PROMPT_VERSION });
  });

  it("a cache miss calls the model and saves with source 'llm' (which also fills the cache)", async () => {
    const provider = stubProvider([VALID_REPLY]);

    await run(claimed(), provider);

    assert.equal(provider.requests.length, 1);
    const [ticket, saved] = firstCallArgs(q.markTriaged);
    assert.equal(ticket.lock_token, "token-1");
    assert.equal(saved.source, "llm");
    assert.deepEqual(saved.result, JSON.parse(VALID_REPLY));
    assert.equal(firstCallArgs(q.recordLlmCall)[0].call.outcome, "success");
  });

  it("a needs_review outcome is never saved as a result, so it never reaches the cache", async () => {
    await run(claimed(), stubProvider(["bad", "bad", "bad"]));

    assert.equal(callCount(q.markTriaged), 0);
    assert.equal(callCount(q.markNeedsReview), 1);
    assert.match(firstCallArgs(q.markNeedsReview)[1], /unusable 3 time/);
    assert.equal(callCount(q.recordLlmCall), 3);
  });
});

describe("processTicket: provider failures", () => {
  it("a temporary failure puts the ticket back in the queue with a backoff delay", async () => {
    await run(claimed({ attempts: 1 }), stubProvider([new TransientProviderError("503")]));

    assert.equal(callCount(q.markFailed), 0);
    const [, delayMs, reason] = firstCallArgs(q.scheduleRetry);
    assert.ok(delayMs >= 500 && delayMs <= 1000, `delay ${delayMs}`);
    assert.equal(reason, "503");
  });

  it("waits at least as long as the provider's Retry-After", async () => {
    await run(claimed(), stubProvider([new TransientProviderError("429", { retryAfterMs: 30_000 })]));
    assert.equal(firstCallArgs(q.scheduleRetry)[1], 30_000);
  });

  it("gives up on the last allowed attempt", async () => {
    await run(claimed({ attempts: 5 }), stubProvider([new TransientProviderError("503")]));

    assert.equal(callCount(q.scheduleRetry), 0);
    assert.match(firstCallArgs(q.markFailed)[1], /Gave up after 5 attempts; last error: 503/);
  });

  it("a permanent failure fails the ticket at once", async () => {
    await run(claimed({ attempts: 1 }), stubProvider([new PermanentProviderError("400 bad request")]));

    assert.equal(callCount(q.scheduleRetry), 0);
    assert.match(firstCallArgs(q.markFailed)[1], /rejected the request: 400 bad request/);
  });

  it("an unexpected error (a bug) is still retried, not lost", async () => {
    await run(claimed(), stubProvider([new TypeError("x is undefined")]));
    assert.equal(callCount(q.scheduleRetry), 1);
  });
});

describe("processTicket: safety", () => {
  it("a ticket past the attempt limit is failed without touching the cache or the model", async () => {
    const provider = stubProvider([VALID_REPLY]);
    await run(claimed({ attempts: 6 }), provider);

    assert.equal(callCount(q.findCachedResult), 0);
    assert.equal(provider.requests.length, 0);
    assert.match(firstCallArgs(q.markFailed)[1], /Gave up after 5 attempts/);
  });

  it("a failure to record usage does not stop the ticket being triaged", async () => {
    q.recordLlmCall.mock.mockImplementation(async () => {
      throw new Error("insert failed");
    });
    await run(claimed(), stubProvider([VALID_REPLY]));
    assert.equal(callCount(q.markTriaged), 1);
  });
});
