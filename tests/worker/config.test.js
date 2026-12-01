const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadWorkerConfig } = require("../../worker/config");

describe("loadWorkerConfig", () => {
  it("uses the defaults when nothing is set", () => {
    assert.deepEqual(loadWorkerConfig({}), {
      concurrency: 5,
      pollIntervalMs: 1000,
      leaseSeconds: 120,
      maxAttempts: 5,
      maxOutputAttempts: 3,
      retryBaseDelayMs: 5000,
      retryMaxDelayMs: 600_000,
      duplicateThreshold: 0.8,
      duplicateWindowDays: 14,
    });
  });

  it("reads values from the environment (as strings)", () => {
    const config = loadWorkerConfig({ WORKER_CONCURRENCY: "10", TRIAGE_MAX_ATTEMPTS: "2" });
    assert.equal(config.concurrency, 10);
    assert.equal(config.maxOutputAttempts, 2);
  });

  it("treats an empty value as not set", () => {
    assert.equal(loadWorkerConfig({ WORKER_CONCURRENCY: "" }).concurrency, 5);
  });

  it("lists every invalid setting in one error", () => {
    assert.throws(
      () => loadWorkerConfig({ WORKER_CONCURRENCY: "0", WORKER_LEASE_SECONDS: "abc" }),
      /Invalid worker configuration: .*WORKER_CONCURRENCY.*WORKER_LEASE_SECONDS/
    );
  });

  it("rejects a base retry delay above the maximum", () => {
    assert.throws(
      () => loadWorkerConfig({ RETRY_BASE_DELAY_MS: "20000", RETRY_MAX_DELAY_MS: "10000" }),
      /RETRY_BASE_DELAY_MS must not exceed RETRY_MAX_DELAY_MS/
    );
  });
});
