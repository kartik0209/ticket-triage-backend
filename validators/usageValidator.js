const { z } = require("zod");

// GET /api/usage/daily?days=
const dailyUsageQuerySchema = z.strictObject({
  days: z.coerce
    .number("days must be a number")
    .int("days must be a whole number")
    .min(1, "days must be at least 1")
    .max(90, "days must be at most 90")
    .default(7),
});

module.exports = { dailyUsageQuerySchema };
