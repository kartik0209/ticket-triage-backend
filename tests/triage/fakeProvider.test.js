const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { createFakeProvider, FAKE_MODEL } = require("../../triage/providers/fakeProvider");
const { createProvider } = require("../../triage/providers");
const { buildMessages } = require("../../triage/prompt");
const { parseTriageOutput } = require("../../triage/outputSchema");
const { TransientProviderError, PermanentProviderError } = require("../../triage/errors");

const ask = (provider, subject, body) => provider.complete({ messages: buildMessages({ subject, body }) });
const triage = async (subject, body) => parseTriageOutput((await ask(createFakeProvider(), subject, body)).text);

describe("fake provider: classification", () => {
  it("double charge -> billing, high", async () => {
    const result = await triage("Charged twice", "I was charged twice this month, please refund me.");
    assert.equal(result.category, "billing");
    assert.equal(result.priority, "high");
  });

  it("cannot log in -> account, high", async () => {
    const result = await triage("Help", "I can't log in since yesterday, the password reset does nothing.");
    assert.equal(result.category, "account");
    assert.equal(result.priority, "high");
  });

  it("outage for everyone -> urgent", async () => {
    const result = await triage("Everything is down", "The app is down for everyone in production, our entire team is blocked.");
    assert.equal(result.category, "technical");
    assert.equal(result.priority, "urgent");
  });

  it("feature request -> feedback, low", async () => {
    const result = await triage("Idea", "Would be nice if you could please add dark mode.");
    assert.equal(result.category, "feedback");
    assert.equal(result.priority, "low");
  });

  it("matches whole words only ('explain' is not 'plan', 'download' is not 'down')", async () => {
    const result = await triage("Question", "Can you explain where the download link is?");
    assert.equal(result.category, "other");
  });

  it("is deterministic and reports usage", async () => {
    const provider = createFakeProvider();
    const first = await ask(provider, "Charged twice", "Refund please");
    const second = await ask(provider, "Charged twice", "Refund please");
    assert.equal(first.text, second.text);
    assert.equal(first.servedModel, FAKE_MODEL);
    assert.ok(first.usage.inputTokens > 0 && first.usage.outputTokens > 0);
  });
});

describe("fake provider: simulated failures", () => {
  const provider = createFakeProvider();

  it("[[fake:timeout]] and [[fake:outage]] are transient", async () => {
    await assert.rejects(ask(provider, "s", "[[fake:timeout]]"), TransientProviderError);
    await assert.rejects(ask(provider, "s", "[[fake:outage]]"), TransientProviderError);
  });

  it("[[fake:rate-limit]] is transient and says when to retry", async () => {
    await assert.rejects(ask(provider, "s", "[[fake:rate-limit]]"), (err) => {
      assert.ok(err instanceof TransientProviderError);
      assert.equal(err.retryAfterMs, 10_000);
      return true;
    });
  });

  it("[[fake:fatal]] is permanent", async () => {
    await assert.rejects(ask(provider, "s", "[[fake:fatal]]"), PermanentProviderError);
  });

  it("[[fake:flaky]] fails once for a given text, then works", async () => {
    const flaky = createFakeProvider();
    await assert.rejects(ask(flaky, "s", "refund [[fake:flaky]]"), TransientProviderError);
    const reply = await ask(flaky, "s", "refund [[fake:flaky]]");
    assert.equal(parseTriageOutput(reply.text).category, "billing");
  });

  it("[[fake:invalid]] replies with output that fails validation", async () => {
    const reply = await ask(provider, "s", "[[fake:invalid]]");
    assert.throws(() => parseTriageOutput(reply.text));
  });

  it("markers only count in the body, not the subject", async () => {
    const reply = await ask(provider, "[[fake:fatal]]", "refund please");
    assert.equal(parseTriageOutput(reply.text).category, "billing");
  });
});

describe("createProvider", () => {
  it("defaults to the fake provider", () => {
    assert.equal(createProvider({}).name, "fake");
  });

  it("the fake ignores LLM_MODEL so its results are never cached under a real model's name", () => {
    assert.equal(createProvider({ LLM_PROVIDER: "fake", LLM_MODEL: "some/real-model" }).model, FAKE_MODEL);
  });

  it("rejects an unknown provider with a helpful message", () => {
    assert.throws(() => createProvider({ LLM_PROVIDER: "nope" }), /Unknown LLM_PROVIDER "nope". Use one of: fake/);
  });
});
