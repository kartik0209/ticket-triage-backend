const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { triageTicket } = require("../../triage/triageTicket");
const { PROMPT_VERSION } = require("../../triage/prompt");
const { createFakeProvider } = require("../../triage/providers/fakeProvider");
const { TransientProviderError, PermanentProviderError } = require("../../triage/errors");
const { stubProvider, VALID_REPLY } = require("../helpers/stubProvider");

const ticket = { subject: "Charged twice", body: "I was charged twice, please refund me." };

// Runs triageTicket and collects every onCall record
const run = async (provider, options = {}) => {
  const calls = [];
  const outcome = await triageTicket(ticket, { provider, onCall: async (call) => calls.push(call), ...options });
  return { outcome, calls };
};

describe("triageTicket: valid output", () => {
  it("returns the validated result after one call", async () => {
    const provider = stubProvider([VALID_REPLY]);
    const { outcome, calls } = await run(provider);

    assert.equal(outcome.outcome, "triaged");
    assert.deepEqual(outcome.result, JSON.parse(VALID_REPLY));
    assert.equal(outcome.attempts, 1);
    assert.equal(outcome.model, "stub-model");
    assert.equal(outcome.promptVersion, PROMPT_VERSION);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].outcome, "success");
    assert.equal(calls[0].inputTokens, 100);
    assert.equal(calls[0].servedModel, "stub-model-2026");
  });

  it("sends the JSON schema to the provider", async () => {
    const provider = stubProvider([VALID_REPLY]);
    await run(provider);
    assert.deepEqual(provider.requests[0].jsonSchema.required, ["category", "priority", "summary"]);
  });
});

describe("triageTicket: invalid output is retried, then needs_review", () => {
  it("retries an unusable reply and shows the model what was wrong", async () => {
    const provider = stubProvider(["not json at all", VALID_REPLY]);
    const { outcome, calls } = await run(provider);

    assert.equal(outcome.outcome, "triaged");
    assert.equal(outcome.attempts, 2);
    assert.deepEqual(calls.map((call) => call.outcome), ["invalid_output", "success"]);

    const retry = provider.requests[1].messages;
    assert.equal(retry.at(-2).role, "assistant");
    assert.equal(retry.at(-2).content, "not json at all");
    assert.match(retry.at(-1).content, /not valid JSON/);
  });

  it("gives up after 3 unusable replies and returns needs_review, never a result", async () => {
    const provider = stubProvider([
      "plain text",
      JSON.stringify({ category: "payments", priority: "high", summary: "x" }),
      JSON.stringify({ category: "billing", priority: "high" }),
      VALID_REPLY, // must never be requested
    ]);
    const { outcome, calls } = await run(provider);

    assert.equal(outcome.outcome, "needs_review");
    assert.equal(outcome.result, undefined);
    assert.equal(outcome.attempts, 3);
    assert.match(outcome.reason, /summary is missing/);
    assert.equal(provider.requests.length, 3);
    assert.deepEqual(calls.map((call) => call.outcome), ["invalid_output", "invalid_output", "invalid_output"]);
  });

  it("each retry only carries the latest failed reply, so the prompt does not grow", async () => {
    const provider = stubProvider(["bad 1", "bad 2", VALID_REPLY]);
    await run(provider);
    assert.equal(provider.requests[1].messages.length, 4);
    assert.equal(provider.requests[2].messages.length, 4);
    assert.equal(provider.requests[2].messages.at(-2).content, "bad 2");
  });

  it("respects maxAttempts", async () => {
    const provider = stubProvider(["bad", VALID_REPLY]);
    const { outcome } = await run(provider, { maxAttempts: 1 });
    assert.equal(outcome.outcome, "needs_review");
    assert.equal(provider.requests.length, 1);
  });
});

describe("triageTicket: provider failures are thrown for the worker to handle", () => {
  it("a transient error is thrown and recorded", async () => {
    const provider = stubProvider([new TransientProviderError("503", { retryAfterMs: 5000 })]);
    const calls = [];
    await assert.rejects(
      triageTicket(ticket, { provider, onCall: async (call) => calls.push(call) }),
      (err) => err instanceof TransientProviderError && err.retryAfterMs === 5000
    );
    assert.deepEqual(calls.map((call) => call.outcome), ["transient_error"]);
  });

  it("a permanent error is thrown and recorded", async () => {
    const provider = stubProvider([new PermanentProviderError("400")]);
    const calls = [];
    await assert.rejects(triageTicket(ticket, { provider, onCall: async (call) => calls.push(call) }), PermanentProviderError);
    assert.deepEqual(calls.map((call) => call.outcome), ["permanent_error"]);
  });

  it("an unusable reply followed by an outage keeps both records", async () => {
    const provider = stubProvider(["bad", new TransientProviderError("timeout")]);
    const calls = [];
    await assert.rejects(triageTicket(ticket, { provider, onCall: async (call) => calls.push(call) }), TransientProviderError);
    assert.deepEqual(calls.map((call) => call.outcome), ["invalid_output", "transient_error"]);
  });
});

describe("triageTicket with the fake provider", () => {
  const fake = createFakeProvider();
  const triage = (body) => triageTicket({ subject: "Charged twice", body }, { provider: fake });

  it("a normal ticket is triaged on the first attempt", async () => {
    const outcome = await triage("Please refund me.");
    assert.equal(outcome.outcome, "triaged");
    assert.equal(outcome.result.category, "billing");
  });

  it("[[fake:invalid-once]] is triaged on the second attempt", async () => {
    const outcome = await triage("Please refund me. [[fake:invalid-once]]");
    assert.equal(outcome.outcome, "triaged");
    assert.equal(outcome.attempts, 2);
  });

  it("[[fake:invalid]] ends in needs_review after 3 attempts", async () => {
    const outcome = await triage("Please refund me. [[fake:invalid]]");
    assert.equal(outcome.outcome, "needs_review");
    assert.equal(outcome.attempts, 3);
  });
});
