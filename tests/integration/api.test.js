const db = require("../helpers/testDb"); // must be first: points the app at the test schema
const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const { createApp } = require("../../app");

const API_KEY = "integration-test-key-0123456789";
const app = createApp({ ...process.env, API_KEY, SUBMIT_RATE_LIMIT_PER_MINUTE: "10000" });

// Requests to protected endpoints carry the API key
const get = (url) => request(app).get(url).set("X-API-Key", API_KEY);
const post = (url) => request(app).post(url).set("X-API-Key", API_KEY);

const valid = { subject: "Charged twice", body: "I was charged twice, please refund me.", customerEmail: "anna@example.com" };

const createTicket = async (overrides = {}) => {
  const res = await post("/api/tickets").send({ ...valid, ...overrides }).expect(202);
  return res.body.data.id;
};

// Marks a ticket triaged directly in the database, as the worker would
const triage = (id, { category = "billing", priority = "high", summary = "The customer was charged twice.", source = "llm" } = {}) =>
  db.pool.query(
    `UPDATE tickets SET status = 'triaged', category = $2, priority = $3, summary = $4,
       triage_source = $5, triage_model = 'test-model', prompt_version = 'v1', triaged_at = now()
     WHERE id = $1`,
    [id, category, priority, summary, source]
  );

// Links a ticket to an earlier one, as the worker's duplicate check would
const linkDuplicate = (id, originalId, similarity = 0.912) =>
  db.pool.query("UPDATE tickets SET duplicate_of = $2, duplicate_similarity = $3 WHERE id = $1", [id, originalId, similarity]);

const recordCall = (ticketId, outcome, inputTokens, outputTokens) =>
  db.pool.query(
    `INSERT INTO llm_calls (ticket_id, provider, model, prompt_version, outcome, input_tokens, output_tokens)
     VALUES ($1, 'fake', 'test-model', 'v1', $2, $3, $4)`,
    [ticketId, outcome, inputTokens, outputTokens]
  );

describe("Tickets API (real database)", { skip: db.skipReason }, () => {
  before(db.createTestSchema);
  after(db.dropTestSchema);
  beforeEach(db.resetTables);

  describe("authentication", () => {
    it("ticket and usage endpoints need the API key", async () => {
      await request(app).post("/api/tickets").send(valid).expect(401);
      await request(app).get("/api/tickets").expect(401);
      await request(app).get("/api/usage/daily").expect(401);
      await request(app).get("/api/tickets").set("X-API-Key", "wrong-key-0123456789abc").expect(401);
      const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM tickets");
      assert.equal(rows[0].n, 0, "an unauthenticated request must not create a ticket");
    });

    it("health checks stay public", async () => {
      const { body } = await request(app).get("/api/health").expect(200);
      assert.equal(body.data.database, "connected");
    });
  });

  describe("POST /api/tickets", () => {
    it("stores the ticket as pending and answers 202 at once, without waiting for the model", async () => {
      const res = await post("/api/tickets")
        .send({ subject: "  Charged twice ", body: valid.body, customerEmail: " Anna@Example.COM " })
        .expect(202);

      const { id, status } = res.body.data;
      assert.equal(status, "pending");
      assert.equal(res.headers.location, `/api/tickets/${id}`);

      const { rows } = await db.pool.query("SELECT subject, customer_email, status, content_hash FROM tickets WHERE id = $1", [id]);
      assert.equal(rows[0].subject, "Charged twice");
      assert.equal(rows[0].customer_email, "anna@example.com");
      assert.equal(rows[0].status, "pending");
      assert.match(rows[0].content_hash, /^[0-9a-f]{64}$/);
    });

    it("rejects invalid input with 400 and lists every problem", async () => {
      const res = await post("/api/tickets").send({ subject: "", customerEmail: "nope", extra: 1 }).expect(400);
      // null is the unknown "extra" key, which belongs to the body as a whole
      const fields = new Set(res.body.data.errors.map((error) => error.field));
      assert.deepEqual(fields, new Set(["subject", "body", "customerEmail", null]));
      const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM tickets");
      assert.equal(rows[0].n, 0, "nothing may be stored");
    });

    it("rejects malformed JSON with 400", async () => {
      const res = await post("/api/tickets").set("Content-Type", "application/json").send("{oops").expect(400);
      assert.equal(res.body.message, "Invalid JSON body");
    });
  });

  describe("GET /api/tickets/:id", () => {
    it("returns a pending ticket with triage: null, zero usage, and no queue internals", async () => {
      const id = await createTicket();
      const { body } = await get(`/api/tickets/${id}`).expect(200);

      assert.equal(body.data.status, "pending");
      assert.equal(body.data.triage, null);
      assert.equal(body.data.body, valid.body);
      assert.deepEqual(body.data.usage, { modelCalls: 0, inputTokens: 0, outputTokens: 0 });
      for (const internal of ["lock_token", "lockToken", "content_hash", "contentHash", "locked_until"]) {
        assert.equal(internal in body.data, false, `${internal} must not be exposed`);
      }
    });

    it("returns the triage result and the model usage once triaged", async () => {
      const id = await createTicket();
      await recordCall(id, "invalid_output", 500, 60);
      await recordCall(id, "success", 520, 70);
      await triage(id);
      const { body } = await get(`/api/tickets/${id}`).expect(200);

      assert.equal(body.data.status, "triaged");
      assert.deepEqual(
        { ...body.data.triage, triagedAt: undefined },
        { category: "billing", priority: "high", summary: "The customer was charged twice.", source: "llm", model: "test-model", promptVersion: "v1", triagedAt: undefined }
      );
      assert.deepEqual(body.data.usage, { modelCalls: 2, inputTokens: 1020, outputTokens: 130 });
    });

    it("404 for an unknown id, 400 for an invalid one", async () => {
      await get("/api/tickets/3f2b8c1e-9d4a-4b6e-8f1a-2c3d4e5f6a7b").expect(404);
      await get("/api/tickets/not-a-uuid").expect(400);
    });
  });

  describe("GET /api/tickets", () => {
    it("pages through every ticket exactly once, newest first", async () => {
      const ids = [];
      for (let i = 0; i < 5; i++) ids.push(await createTicket({ subject: `Ticket ${i}` }));

      const seen = [];
      let cursor = null;
      do {
        const { body } = await get("/api/tickets").query({ limit: 2, ...(cursor && { cursor }) }).expect(200);
        assert.ok(body.data.items.length <= 2);
        seen.push(...body.data.items.map((item) => item.id));
        cursor = body.data.nextCursor;
      } while (cursor);

      assert.deepEqual(seen, [...ids].reverse());
    });

    it("never skips or repeats tickets created in the same microsecond", async () => {
      const { rows } = await db.pool.query(
        `INSERT INTO tickets (subject, body, customer_email, content_hash, created_at)
         SELECT 'Same time ' || n, 'b', 'p@example.com', 'h' || n, '2026-01-01 00:00:00.123456+00'
         FROM generate_series(1, 4) AS n RETURNING id`
      );
      const seen = [];
      let cursor = null;
      do {
        const { body } = await get("/api/tickets").query({ limit: 1, ...(cursor && { cursor }) }).expect(200);
        seen.push(...body.data.items.map((item) => item.id));
        cursor = body.data.nextCursor;
      } while (cursor);

      assert.deepEqual([...seen].sort(), rows.map((row) => row.id).sort());
    });

    it("filters by status, category and priority", async () => {
      const billingHigh = await createTicket();
      const technicalLow = await createTicket({ subject: "Slow export" });
      await createTicket({ subject: "Still pending" });
      await triage(billingHigh);
      await triage(technicalLow, { category: "technical", priority: "low", summary: "The export is slow." });

      const ids = async (query) => (await get("/api/tickets").query(query).expect(200)).body.data.items.map((item) => item.id);

      assert.equal((await ids({ status: "pending" })).length, 1);
      assert.deepEqual((await ids({ status: "triaged" })).sort(), [billingHigh, technicalLow].sort());
      assert.deepEqual(await ids({ category: "technical" }), [technicalLow]);
      assert.deepEqual(await ids({ category: "billing", priority: "high" }), [billingHigh]);
      assert.deepEqual(await ids({ priority: "urgent" }), []);
    });

    it("rejects invalid filters and cursors with 400", async () => {
      for (const query of [{ status: "super-urgent" }, { limit: 0 }, { limit: 101 }, { cursor: "garbage" }, { page: 2 }]) {
        await get("/api/tickets").query(query).expect(400);
      }
    });
  });

  describe("likely duplicates", () => {
    it("are shown on both tickets: duplicateOf on the new one, duplicates on the original", async () => {
      const original = await createTicket();
      const followUp = await createTicket({ subject: "Still charged twice" });
      await linkDuplicate(followUp, original);

      const newer = (await get(`/api/tickets/${followUp}`).expect(200)).body.data;
      assert.deepEqual(newer.duplicateOf, { id: original, similarity: 0.912 });
      assert.deepEqual(newer.duplicates, []);

      const older = (await get(`/api/tickets/${original}`).expect(200)).body.data;
      assert.equal(older.duplicateOf, null);
      assert.deepEqual(older.duplicates, [followUp]);
      assert.equal("embedding" in older, false, "the embedding itself is never exposed");
    });

    it("can be listed or hidden with isDuplicate", async () => {
      const original = await createTicket();
      const followUp = await createTicket({ subject: "Still charged twice" });
      await linkDuplicate(followUp, original);

      const ids = async (isDuplicate) =>
        (await get("/api/tickets").query({ isDuplicate }).expect(200)).body.data.items.map((item) => item.id);
      assert.deepEqual(await ids("true"), [followUp]);
      assert.deepEqual(await ids("false"), [original]);
      await get("/api/tickets").query({ isDuplicate: "maybe" }).expect(400);
    });
  });

  describe("GET /api/usage/daily", () => {
    it("totals model calls, tokens and outcomes per day, with cache hits and duplicates counted separately", async () => {
      const fromModel = await createTicket();
      const fromCache = await createTicket({ subject: "Same text again" });
      const unusable = await createTicket({ subject: "Bad output" });
      await recordCall(fromModel, "success", 500, 60);
      await recordCall(unusable, "invalid_output", 400, 50);
      await recordCall(unusable, "transient_error", 0, 0);
      await db.pool.query(
        `INSERT INTO llm_calls (ticket_id, provider, model, outcome, input_tokens, purpose)
         VALUES ($1, 'fake', 'test-embed', 'success', 30, 'embedding')`,
        [fromCache]
      );
      await linkDuplicate(fromCache, fromModel);
      await triage(fromModel);
      await triage(fromCache, { source: "cache" });

      const { body } = await get("/api/usage/daily").query({ days: 3 }).expect(200);
      assert.equal(body.data.days, 3);
      assert.equal(body.data.timezone, "UTC");
      assert.equal(body.data.daily.length, 3, "days without activity are included");

      const [today, ...earlier] = body.data.daily;
      assert.equal(today.date, new Date().toISOString().slice(0, 10));
      assert.deepEqual(today, {
        date: today.date,
        modelCalls: 4,
        inputTokens: 930,
        outputTokens: 110,
        byOutcome: { success: 2, invalidOutput: 1, transientError: 1, permanentError: 0 },
        embeddingCalls: 1,
        ticketsTriaged: 2,
        fromCache: 1,
        duplicatesLinked: 1,
      });
      assert.ok(earlier.every((day) => day.modelCalls === 0 && day.ticketsTriaged === 0));
    });

    it("defaults to 7 days and rejects out-of-range values", async () => {
      const { body } = await get("/api/usage/daily").expect(200);
      assert.equal(body.data.daily.length, 7);
      for (const days of [0, 91, "abc"]) {
        await get("/api/usage/daily").query({ days }).expect(400);
      }
    });
  });

  it("unknown routes answer 404", async () => {
    await get("/api/nothing-here").expect(404);
  });
});
