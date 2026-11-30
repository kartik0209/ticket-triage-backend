process.env.LOG_LEVEL = "error"; // before the logger loads: keep test output readable
require("../../config/globals");
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const request = require("supertest");
const { setupMiddleware, setupErrorHandlers } = require("../../middleware");
const requireApiKey = require("../../middlewares/apiKey");
const { createSubmitRateLimit } = require("../../middlewares/security");
const { loadApiConfig } = require("../../config/apiConfig");
const { createApp } = require("../../app");

const KEY_A = "key-a-0123456789abcdef";
const KEY_B = "key-b-0123456789abcdef";

// A tiny app with the real middleware stack and one protected route
const appWith = (...middleware) => {
  const app = express();
  setupMiddleware(app);
  app.post("/thing", ...middleware, (req, res) => res.handler.response(STATUS_CODES.SUCCESS, "ok"));
  setupErrorHandlers(app);
  return app;
};

describe("requireApiKey", () => {
  const app = appWith(requireApiKey([KEY_A, KEY_B]));

  it("rejects a request without a key with 401", async () => {
    const res = await request(app).post("/thing").expect(401);
    assert.match(res.body.message, /X-API-Key/);
  });

  it("rejects a wrong key, including one that differs only in case", async () => {
    await request(app).post("/thing").set("X-API-Key", "not-the-right-key-at-all").expect(401);
    await request(app).post("/thing").set("X-API-Key", KEY_A.toUpperCase()).expect(401);
  });

  it("accepts any of the configured keys (so keys can be rotated)", async () => {
    await request(app).post("/thing").set("X-API-Key", KEY_A).expect(200);
    await request(app).post("/thing").set("X-API-Key", KEY_B).expect(200);
  });
});

describe("submission rate limit", () => {
  it("allows the limit, then answers 429 with Retry-After", async () => {
    const app = appWith(createSubmitRateLimit(2));
    await request(app).post("/thing").set("X-API-Key", KEY_A).expect(200);
    await request(app).post("/thing").set("X-API-Key", KEY_A).expect(200);

    const res = await request(app).post("/thing").set("X-API-Key", KEY_A).expect(429);
    const retryAfter = Number(res.headers["retry-after"]);
    assert.ok(retryAfter >= 1 && retryAfter <= 60, `Retry-After was ${res.headers["retry-after"]}`);
    assert.equal(res.body.data.retryAfterSeconds, retryAfter);
    assert.match(res.body.message, /limit is 2 per minute/);
    assert.ok(res.headers.ratelimit, "standard RateLimit header missing");
  });

  it("counts each API key separately", async () => {
    const app = appWith(createSubmitRateLimit(1));
    await request(app).post("/thing").set("X-API-Key", KEY_A).expect(200);
    await request(app).post("/thing").set("X-API-Key", KEY_A).expect(429);
    await request(app).post("/thing").set("X-API-Key", KEY_B).expect(200);
  });
});

describe("loadApiConfig", () => {
  it("requires API_KEY, so the server never starts unprotected", () => {
    assert.throws(() => loadApiConfig({}), /API_KEY is required/);
    assert.throws(() => loadApiConfig({ API_KEY: "" }), /API_KEY is required/);
    assert.throws(() => loadApiConfig({ API_KEY: " , " }), /API_KEY is required/);
    assert.throws(() => createApp({}), /API_KEY is required/);
  });

  it("rejects keys shorter than 16 characters", () => {
    assert.throws(() => loadApiConfig({ API_KEY: "short" }), /at least 16 characters/);
  });

  it("accepts several comma-separated keys and defaults to 30 submissions a minute", () => {
    assert.deepEqual(loadApiConfig({ API_KEY: ` ${KEY_A} , ${KEY_B} ` }), {
      apiKeys: [KEY_A, KEY_B],
      submitRateLimitPerMinute: 30,
    });
  });

  it("reads and checks the rate limit", () => {
    assert.equal(loadApiConfig({ API_KEY: KEY_A, SUBMIT_RATE_LIMIT_PER_MINUTE: "100" }).submitRateLimitPerMinute, 100);
    assert.throws(() => loadApiConfig({ API_KEY: KEY_A, SUBMIT_RATE_LIMIT_PER_MINUTE: "0" }), /Invalid API configuration/);
  });
});
