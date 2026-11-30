const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  createOpenRouterProvider,
  openRouterConfigFromEnv,
  parseRetryAfterMs,
} = require("../../triage/providers/openRouterProvider");
const { createProvider } = require("../../triage/providers");
const { triageTicket } = require("../../triage/triageTicket");
const { buildMessages } = require("../../triage/prompt");
const { TRIAGE_JSON_SCHEMA } = require("../../triage/outputSchema");
const { TransientProviderError, PermanentProviderError } = require("../../triage/errors");

// No network: fetch is replaced with a function that returns canned responses.

const API_KEY = "sk-or-test-secret-key";
const messages = buildMessages({ subject: "Charged twice", body: "Please refund me." });
const ANSWER = JSON.stringify({ category: "billing", priority: "high", summary: "The customer was charged twice." });

const completion = (content, extra = {}) => ({
  id: "gen-1",
  model: "openai/gpt-5-mini",
  choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
  usage: { prompt_tokens: 812, completion_tokens: 96 },
  ...extra,
});

const jsonResponse = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

// A provider whose fetch returns `reply` (a Response, or a function of the request) and records requests
const providerReturning = (reply, options = {}) => {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    return typeof reply === "function" ? reply(url, init) : reply;
  };
  const provider = createOpenRouterProvider({ apiKey: API_KEY, model: "openai/gpt-5-mini", fetch, ...options });
  return { provider, requests };
};

const ask = (provider) => provider.complete({ messages, jsonSchema: TRIAGE_JSON_SCHEMA });

const rejectsWith = async (promise, ErrorType, pattern, check = () => {}) =>
  assert.rejects(promise, (err) => {
    assert.ok(err instanceof ErrorType, `expected ${ErrorType.name}, got ${err.name}: ${err.message}`);
    assert.match(err.message, pattern);
    assert.ok(!err.message.includes(API_KEY), "the API key must never appear in an error message");
    check(err);
    return true;
  });

describe("OpenRouter provider: request", () => {
  it("sends the model, messages, JSON schema and settings to the chat completions endpoint", async () => {
    const { provider, requests } = providerReturning(jsonResponse(200, completion(ANSWER)), { maxTokens: 1500, reasoningEffort: "low" });
    await ask(provider);

    const [{ url, init, body }] = requests;
    assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(init.method, "POST");
    assert.equal(init.headers.Authorization, `Bearer ${API_KEY}`);
    assert.equal(body.model, "openai/gpt-5-mini");
    assert.deepEqual(body.messages, messages);
    assert.equal(body.max_tokens, 1500);
    assert.deepEqual(body.reasoning, { effort: "low" });
    assert.equal(body.response_format.type, "json_schema");
    assert.equal(body.response_format.json_schema.strict, true);
    assert.deepEqual(body.response_format.json_schema.schema, TRIAGE_JSON_SCHEMA);
    assert.deepEqual(body.provider, { require_parameters: true });
  });

  it("leaves out the reasoning setting when it is turned off", async () => {
    const { provider, requests } = providerReturning(jsonResponse(200, completion(ANSWER)), { reasoningEffort: undefined });
    await ask(provider);
    assert.equal("reasoning" in requests[0].body, false);
  });
});

describe("OpenRouter provider: successful replies", () => {
  it("returns the text, the model that answered, and token usage", async () => {
    const { provider } = providerReturning(jsonResponse(200, completion(ANSWER)));
    const reply = await ask(provider);

    assert.equal(reply.text, ANSWER);
    assert.equal(reply.servedModel, "openai/gpt-5-mini");
    assert.equal(reply.finishReason, "stop");
    assert.deepEqual(reply.usage, { inputTokens: 812, outputTokens: 96 });
  });

  it("turns an empty or refused answer (content: null) into empty text, which validation will reject", async () => {
    const { provider } = providerReturning(jsonResponse(200, completion(null)));
    assert.equal((await ask(provider)).text, "");
  });

  it("works end to end with triageTicket", async () => {
    const { provider } = providerReturning(jsonResponse(200, completion("```json\n" + ANSWER + "\n```")));
    const outcome = await triageTicket({ subject: "Charged twice", body: "Refund" }, { provider });
    assert.equal(outcome.outcome, "triaged");
    assert.equal(outcome.model, "openai/gpt-5-mini");
    assert.equal(outcome.result.category, "billing");
  });
});

describe("OpenRouter provider: failures", () => {
  it("429 is temporary and respects Retry-After", async () => {
    const { provider } = providerReturning(jsonResponse(429, { error: { code: 429, message: "Rate limit exceeded" } }, { "Retry-After": "12" }));
    await rejectsWith(ask(provider), TransientProviderError, /429: Rate limit exceeded/, (err) => assert.equal(err.retryAfterMs, 12_000));
  });

  for (const status of [408, 500, 502, 503]) {
    it(`${status} is temporary`, async () => {
      const { provider } = providerReturning(jsonResponse(status, { error: { code: status, message: "upstream trouble" } }));
      await rejectsWith(ask(provider), TransientProviderError, new RegExp(`${status}: upstream trouble`));
    });
  }

  it("an HTML error page (not JSON) is still handled", async () => {
    const { provider } = providerReturning(new Response("<html>Bad Gateway</html>", { status: 502, statusText: "Bad Gateway" }));
    await rejectsWith(ask(provider), TransientProviderError, /502: Bad Gateway/);
  });

  for (const status of [401, 402, 404]) {
    it(`${status} (key, credits or model problem) waits 5 minutes instead of failing tickets`, async () => {
      const { provider } = providerReturning(jsonResponse(status, { error: { code: status, message: "problem" } }));
      await rejectsWith(ask(provider), TransientProviderError, /check OPENROUTER_API_KEY, credits and the model ids/, (err) =>
        assert.equal(err.retryAfterMs, 5 * 60 * 1000));
    });
  }

  for (const status of [400, 403]) {
    it(`${status} is permanent`, async () => {
      const { provider } = providerReturning(jsonResponse(status, { error: { code: status, message: "rejected" } }));
      await rejectsWith(ask(provider), PermanentProviderError, new RegExp(`${status}: rejected`));
    });
  }

  it("a 200 carrying an upstream error is temporary", async () => {
    const { provider } = providerReturning(jsonResponse(200, { error: { code: 502, message: "Provider returned error" } }));
    await rejectsWith(ask(provider), TransientProviderError, /502: Provider returned error/);
  });

  it("a network failure is temporary", async () => {
    const { provider } = providerReturning(() => {
      throw new TypeError("fetch failed");
    });
    await rejectsWith(ask(provider), TransientProviderError, /Could not reach OpenRouter: fetch failed/);
  });

  it("a slow reply is cut off at the timeout and is temporary", async () => {
    const hang = (url, init) =>
      new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    const { provider } = providerReturning(hang, { timeoutMs: 50 });
    await rejectsWith(ask(provider), TransientProviderError, /did not answer within 50 ms/);
  });
});

describe("parseRetryAfterMs", () => {
  it("reads seconds", () => assert.equal(parseRetryAfterMs("30"), 30_000));
  it("reads an HTTP date", () => {
    const ms = parseRetryAfterMs(new Date(Date.now() + 60_000).toUTCString());
    assert.ok(ms > 55_000 && ms <= 60_000, `got ${ms}`);
  });
  it("ignores missing or unreadable values", () => {
    assert.equal(parseRetryAfterMs(null), undefined);
    assert.equal(parseRetryAfterMs("soon"), undefined);
    assert.equal(parseRetryAfterMs("-5"), undefined);
  });
  it("caps very long waits at one hour", () => assert.equal(parseRetryAfterMs("999999"), 60 * 60 * 1000));
});

describe("OpenRouter configuration", () => {
  const env = { OPENROUTER_API_KEY: "k", LLM_MODEL: "openai/gpt-5-mini" };

  it("uses sensible defaults", () => {
    assert.deepEqual(openRouterConfigFromEnv(env), {
      apiKey: "k",
      model: "openai/gpt-5-mini",
      timeoutMs: 30_000,
      maxTokens: 2000,
      reasoningEffort: "low",
      baseUrl: "https://openrouter.ai/api",
    });
  });

  it("requires the API key and the model, with clear messages", () => {
    assert.throws(() => openRouterConfigFromEnv({ LLM_MODEL: "m" }), /OPENROUTER_API_KEY is required/);
    assert.throws(() => openRouterConfigFromEnv({ OPENROUTER_API_KEY: "k", LLM_MODEL: "" }), /LLM_MODEL is required/);
  });

  it("reasoning effort 'none' leaves the setting out; unknown values are rejected", () => {
    assert.equal(openRouterConfigFromEnv({ ...env, LLM_REASONING_EFFORT: "none" }).reasoningEffort, undefined);
    assert.throws(() => openRouterConfigFromEnv({ ...env, LLM_REASONING_EFFORT: "extreme" }), /Invalid OpenRouter configuration/);
  });

  it("createProvider builds it from LLM_PROVIDER=openrouter, and fails fast without a key", () => {
    const provider = createProvider({ LLM_PROVIDER: "openrouter", ...env });
    assert.equal(provider.name, "openrouter");
    assert.equal(provider.model, "openai/gpt-5-mini");
    assert.throws(() => createProvider({ LLM_PROVIDER: "openrouter", LLM_MODEL: "m" }), /OPENROUTER_API_KEY is required/);
  });
});
