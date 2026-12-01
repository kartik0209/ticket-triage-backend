const { z } = require("zod");

// An integer setting with a default. An empty value in .env counts as "not set".
const intSetting = (min, max, fallback) =>
  z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(min).max(max).default(fallback)
  );

const envSchema = z.object({
  WORKER_CONCURRENCY: intSetting(1, 50, 5),             // tickets processed at the same time by one worker
  WORKER_POLL_INTERVAL_MS: intSetting(100, 60_000, 1000), // how often an idle worker looks for new tickets
  WORKER_LEASE_SECONDS: intSetting(10, 3600, 120),      // how long a claimed ticket stays reserved
  WORKER_MAX_ATTEMPTS: intSetting(1, 20, 5),            // claims before a ticket is marked failed
  TRIAGE_MAX_ATTEMPTS: intSetting(1, 10, 3),            // model calls per claim when replies are unusable
  RETRY_BASE_DELAY_MS: intSetting(100, 3_600_000, 5000),  // first retry delay after a provider failure
  RETRY_MAX_DELAY_MS: intSetting(1000, 86_400_000, 600_000), // longest retry delay
  // Duplicate detection: how similar (cosine, 0 to 1) a ticket must be to an
  // earlier one from the same customer to be linked, and how far back to look.
  // 0.80 was measured on qwen3-embedding-8b: rewordings and follow-ups of the
  // same problem scored 0.86-0.90, a different problem on the same topic 0.60.
  DUPLICATE_SIMILARITY_THRESHOLD: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().min(0).max(1).default(0.8)
  ),
  DUPLICATE_WINDOW_DAYS: intSetting(1, 365, 14),
});

/**
 * Reads the worker settings from the environment, with defaults.
 * Throws one clear error listing every invalid setting.
 *
 * The lease must outlast a whole claim: up to TRIAGE_MAX_ATTEMPTS model calls,
 * each bounded by the provider timeout. With the defaults that is 3 x 30s = 90s,
 * inside the 120s lease.
 */
const loadWorkerConfig = (env = process.env) => {
  const parsed = envSchema.safeParse(env);

  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
    throw new Error(`Invalid worker configuration: ${problems.join("; ")}`);
  }

  const settings = parsed.data;
  if (settings.RETRY_BASE_DELAY_MS > settings.RETRY_MAX_DELAY_MS) {
    throw new Error("Invalid worker configuration: RETRY_BASE_DELAY_MS must not exceed RETRY_MAX_DELAY_MS");
  }

  return {
    concurrency: settings.WORKER_CONCURRENCY,
    pollIntervalMs: settings.WORKER_POLL_INTERVAL_MS,
    leaseSeconds: settings.WORKER_LEASE_SECONDS,
    maxAttempts: settings.WORKER_MAX_ATTEMPTS,
    maxOutputAttempts: settings.TRIAGE_MAX_ATTEMPTS,
    retryBaseDelayMs: settings.RETRY_BASE_DELAY_MS,
    retryMaxDelayMs: settings.RETRY_MAX_DELAY_MS,
    duplicateThreshold: settings.DUPLICATE_SIMILARITY_THRESHOLD,
    duplicateWindowDays: settings.DUPLICATE_WINDOW_DAYS,
  };
};

module.exports = { loadWorkerConfig };
