const db = require("../helpers/testDb"); // must be first: points the app at the test schema
const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const queue = require("../../worker/queue");
const ticketService = require("../../services/ticketService");
const { createWorker } = require("../../worker/worker");
const { createFakeProvider } = require("../../triage/providers/fakeProvider");
const { logger } = require("../../config/logger");
const { runMigrations } = require("../../db/migrate");
const { computeContentHash } = require("../../utils/contentHash");

const RESULT = { category: "billing", priority: "high", summary: "The customer was charged twice." };
const SAVE = { result: RESULT, source: "llm", model: "test-model", promptVersion: "v1" };

const create = (subject = "Charged twice", body = "Refund please.") =>
  ticketService.createTicket({ subject, body, customerEmail: "qa@example.com" }).then((ticket) => ticket.id);
const row = async (id) => (await db.pool.query("SELECT * FROM tickets WHERE id = $1", [id])).rows[0];
const count = async (sql, params = []) => (await db.pool.query(sql, params)).rows[0].n;

const workerConfig = {
  concurrency: 3,
  pollIntervalMs: 100,
  leaseSeconds: 30,
  maxAttempts: 3,
  maxOutputAttempts: 3,
  retryBaseDelayMs: 50,
  retryMaxDelayMs: 200,
};

// Runs `workers` workers until every given ticket is triaged, needs_review or failed
const runWorkersUntilDone = async (ids, { workers = 2, provider = createFakeProvider({ latencyMs: 30 }) } = {}) => {
  const running = Array.from({ length: workers }, () => createWorker({ provider, config: workerConfig, logger }));
  const runs = running.map((worker) => worker.run());
  const deadline = Date.now() + 60_000;

  while (Date.now() < deadline) {
    const done = await count(
      "SELECT count(*)::int AS n FROM tickets WHERE id = ANY($1) AND status IN ('triaged', 'needs_review', 'failed')",
      [ids]
    );
    if (done === ids.length) break;
    await db.sleep(150);
  }

  running.forEach((worker) => worker.stop());
  await Promise.all(runs);
};

describe("Queue and workers (real database)", { skip: db.skipReason }, () => {
  before(db.createTestSchema);
  after(db.dropTestSchema);
  beforeEach(db.resetTables);

  it("running the migrations again changes nothing", async () => {
    assert.deepEqual(await runMigrations(), []);
  });

  describe("claiming", () => {
    it("workers claiming at the same moment never get the same ticket", async () => {
      const ids = [];
      for (let i = 0; i < 20; i++) ids.push(await create(`Ticket ${i}`));

      // Four claims racing for five tickets each
      const batches = await Promise.all([1, 2, 3, 4].map(() => queue.claimTickets(5, 30)));
      const claimed = batches.flat().map((ticket) => ticket.id);

      assert.equal(claimed.length, 20);
      assert.equal(new Set(claimed).size, 20, "a ticket was claimed twice");
      assert.ok(batches.flat().every((ticket) => ticket.attempts === 1));
    });

    it("a claimed ticket is not handed out again until its lease expires", async () => {
      const id = await create();
      const [first] = await queue.claimTickets(1, 1);
      assert.equal(first.id, id);
      assert.deepEqual(await queue.claimTickets(1, 1), [], "claimed again while the lease was valid");

      await db.sleep(1200);
      const [again] = await queue.claimTickets(1, 30);
      assert.equal(again.id, id);
      assert.equal(again.attempts, 2);
      assert.notEqual(again.lock_token, first.lock_token);
    });

    it("a ticket waiting for its retry time is not claimed early", async () => {
      await create();
      const [ticket] = await queue.claimTickets(1, 30);
      assert.equal(await queue.scheduleRetry(ticket, 60_000, "503"), true);

      assert.deepEqual(await queue.claimTickets(1, 30), []);
      const saved = await row(ticket.id);
      assert.equal(saved.status, "pending");
      assert.equal(saved.last_error, "503");
      assert.equal(saved.lock_token, null);
    });
  });

  describe("saving results", () => {
    it("a worker whose lease expired cannot overwrite the new owner's result", async () => {
      const id = await create();
      const [stale] = await queue.claimTickets(1, 1);
      await db.sleep(1200);
      const [current] = await queue.claimTickets(1, 30);

      assert.equal(await queue.markTriaged(current, SAVE), true);
      const lateResult = { ...SAVE, result: { category: "other", priority: "low", summary: "Stale." } };
      assert.equal(await queue.markTriaged(stale, lateResult), false);
      assert.equal((await row(id)).category, "billing");
    });

    it("a result from the model is cached in the same statement; a cached result is not cached again", async () => {
      await create("Charged twice", "Refund please.");
      const [fromModel] = await queue.claimTickets(1, 30);
      await queue.markTriaged(fromModel, SAVE);

      await create("Charged twice", "Refund please.");
      const [fromCache] = await queue.claimTickets(1, 30);
      await queue.markTriaged(fromCache, { ...SAVE, source: "cache" });

      assert.equal(await count("SELECT count(*)::int AS n FROM triage_cache"), 1);
      assert.deepEqual(
        await queue.findCachedResult({ contentHash: computeContentHash("Charged twice", "Refund please."), model: "test-model", promptVersion: "v1" }),
        RESULT
      );
      assert.equal(await queue.findCachedResult({ contentHash: fromModel.content_hash, model: "test-model", promptVersion: "v2" }), null);
    });

    it("a write that loses the lease adds nothing to the cache", async () => {
      await create();
      const [stale] = await queue.claimTickets(1, 1);
      await db.sleep(1200);
      await queue.claimTickets(1, 30);

      assert.equal(await queue.markTriaged(stale, SAVE), false);
      assert.equal(await count("SELECT count(*)::int AS n FROM triage_cache"), 0);
    });

    it("the database itself refuses an invalid result, even if code tried to save one", async () => {
      const id = await create();
      const [ticket] = await queue.claimTickets(1, 30);
      const invalid = { ...SAVE, result: { ...RESULT, category: "payments" } };

      await assert.rejects(queue.markTriaged(ticket, invalid), /tickets_category_check|triage_cache_category_check/);
      assert.equal((await row(id)).status, "processing", "nothing may change");
      assert.equal(await count("SELECT count(*)::int AS n FROM triage_cache"), 0);
    });
  });

  describe("workers end to end (fake provider)", () => {
    it("two workers process a batch: every ticket exactly once", async () => {
      const ids = [];
      for (let i = 0; i < 20; i++) ids.push(await create(`Batch ${i}`, `Question ${i} about my invoice.`));
      await runWorkersUntilDone(ids);

      const rows = (await db.pool.query("SELECT status, attempts, lock_token FROM tickets WHERE id = ANY($1)", [ids])).rows;
      assert.ok(rows.every((r) => r.status === "triaged" && r.attempts === 1 && r.lock_token === null));
      assert.equal(await count("SELECT count(*)::int AS n FROM llm_calls WHERE outcome = 'success'"), 20, "each ticket sent to the model exactly once");
    });

    it("the same text later is served from the cache with no model call", async () => {
      const first = await create("Charged twice", "Refund please.");
      await runWorkersUntilDone([first]);
      const second = await create("Charged   twice", "Refund   please.");
      await runWorkersUntilDone([second]);

      assert.equal((await row(second)).triage_source, "cache");
      assert.equal(await count("SELECT count(*)::int AS n FROM llm_calls WHERE ticket_id = $1", [second]), 0);
    });

    it("unusable output ends in needs_review and is never cached", async () => {
      const id = await create("Refund", "Refund please [[fake:invalid]]");
      await runWorkersUntilDone([id]);

      const saved = await row(id);
      assert.equal(saved.status, "needs_review");
      assert.equal(saved.category, null);
      assert.match(saved.last_error, /unusable 3 time/);
      assert.equal(await count("SELECT count(*)::int AS n FROM triage_cache"), 0);
    });

    it("a temporary provider failure is retried later and then succeeds", async () => {
      const id = await create("Refund", "Refund please [[fake:flaky]]");
      await runWorkersUntilDone([id]);

      const saved = await row(id);
      assert.equal(saved.status, "triaged");
      assert.equal(saved.attempts, 2);
      const outcomes = (await db.pool.query("SELECT outcome FROM llm_calls WHERE ticket_id = $1 ORDER BY id", [id])).rows.map((r) => r.outcome);
      assert.deepEqual(outcomes, ["transient_error", "success"]);
    });

    it("a provider that keeps failing ends in failed after the attempt limit", async () => {
      const id = await create("Refund", "Refund please [[fake:outage]]");
      await runWorkersUntilDone([id]);

      const saved = await row(id);
      assert.equal(saved.status, "failed");
      assert.equal(saved.attempts, workerConfig.maxAttempts);
      assert.match(saved.last_error, /Gave up after 3 attempts/);
    });
  });
});
