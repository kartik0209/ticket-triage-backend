const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { computeRetryDelayMs } = require("../../worker/backoff");

const options = { baseMs: 1000, maxMs: 60_000 };
const lowest = (attempt, extra = {}) => computeRetryDelayMs(attempt, { ...options, ...extra, random: () => 0 });
const highest = (attempt, extra = {}) => computeRetryDelayMs(attempt, { ...options, ...extra, random: () => 1 });

describe("computeRetryDelayMs", () => {
  it("doubles with each attempt", () => {
    assert.deepEqual([1, 2, 3, 4].map((attempt) => highest(attempt)), [1000, 2000, 4000, 8000]);
  });

  it("is never below half the exponential delay (equal jitter)", () => {
    assert.deepEqual([1, 2, 3, 4].map((attempt) => lowest(attempt)), [500, 1000, 2000, 4000]);
  });

  it("stays within [half, full] for random values in between", () => {
    for (let i = 0; i < 100; i++) {
      const delay = computeRetryDelayMs(3, options);
      assert.ok(delay >= 2000 && delay <= 4000, `delay ${delay} out of range`);
    }
  });

  it("is capped at maxMs, even for huge attempt numbers", () => {
    assert.equal(highest(10), 60_000);
    assert.equal(highest(5000), 60_000);
  });

  it("waits at least as long as the provider's Retry-After", () => {
    assert.equal(lowest(1, { retryAfterMs: 10_000 }), 10_000);
    assert.equal(highest(10, { retryAfterMs: 90_000 }), 90_000);
  });

  it("ignores a missing Retry-After", () => {
    assert.equal(lowest(1, { retryAfterMs: undefined }), 500);
  });
});
