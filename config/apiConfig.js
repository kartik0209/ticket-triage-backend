const { z } = require("zod");

const blankToUndefined = (value) => (value === "" ? undefined : value);

const envSchema = z.object({
  // One or more keys, comma-separated, so a key can be rotated without downtime:
  // add the new key, move clients over, then remove the old one.
  API_KEY: z.preprocess(
    blankToUndefined,
    z
      .string({ error: "API_KEY is required: set it in .env (one or more keys, comma-separated)" })
      .transform((value) => value.split(",").map((key) => key.trim()).filter(Boolean))
      .pipe(
        z
          .array(z.string().min(16, "each API key must be at least 16 characters long"))
          .min(1, "API_KEY is required: set it in .env (one or more keys, comma-separated)")
      )
  ),
  // Ticket submissions allowed per API key per minute
  SUBMIT_RATE_LIMIT_PER_MINUTE: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(100_000).default(30)),
});

/**
 * Settings for the HTTP API. Throws one clear error if they are missing or
 * invalid, so the server refuses to start instead of running unprotected.
 */
const loadApiConfig = (env = process.env) => {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid API configuration: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
  }
  return {
    apiKeys: parsed.data.API_KEY,
    submitRateLimitPerMinute: parsed.data.SUBMIT_RATE_LIMIT_PER_MINUTE,
  };
};

module.exports = { loadApiConfig };
