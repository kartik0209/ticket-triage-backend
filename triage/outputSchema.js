const { z } = require("zod");
const { CATEGORIES, PRIORITIES, LIMITS } = require("../utils/constants");
const { InvalidOutputError } = require("./errors");

// Small, harmless differences ("Billing", " high ") are normalized. Anything
// outside the allowed lists is rejected, never guessed or mapped.
const enumField = (field, values) =>
  z
    .string({ error: `${field} is missing or not a string` })
    .trim()
    .toLowerCase()
    .pipe(z.enum(values, `${field} must be one of: ${values.join(", ")}`));

/**
 * The only shape of model output that may reach the database.
 * Extra keys (e.g. a "reasoning" field) are dropped, not stored.
 */
const triageResultSchema = z.object(
  {
    category: enumField("category", CATEGORIES),
    priority: enumField("priority", PRIORITIES),
    summary: z
      .string({ error: "summary is missing or not a string" })
      .trim()
      .min(1, "summary must not be empty")
      .max(LIMITS.SUMMARY_MAX, `summary must be at most ${LIMITS.SUMMARY_MAX} characters`)
      .refine((summary) => !/[\r\n]/.test(summary), "summary must be a single line"),
  },
  { error: "the reply must be a JSON object" }
);

/**
 * The same contract as JSON Schema, sent to providers that support
 * structured output so the model is steered toward a valid answer.
 * It is a hint only: every reply is still checked with triageResultSchema.
 */
const TRIAGE_JSON_SCHEMA = Object.freeze({
  type: "object",
  properties: {
    category: { type: "string", enum: [...CATEGORIES] },
    priority: { type: "string", enum: [...PRIORITIES] },
    summary: { type: "string", description: "One sentence summarising the ticket" },
  },
  required: ["category", "priority", "summary"],
  additionalProperties: false,
});

// Many models wrap JSON in ```json fences even when told not to
const stripCodeFence = (text) => {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1] : trimmed;
};

/**
 * Turns the model's raw reply into a validated { category, priority, summary }.
 * Throws InvalidOutputError (with a reason the model can be shown) otherwise.
 */
const parseTriageOutput = (text) => {
  if (typeof text !== "string" || text.trim() === "") {
    throw new InvalidOutputError("the reply was empty");
  }

  let data;
  try {
    data = JSON.parse(stripCodeFence(text));
  } catch {
    throw new InvalidOutputError("the reply is not valid JSON");
  }

  const result = triageResultSchema.safeParse(data);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => issue.message).join("; ");
    throw new InvalidOutputError(`the reply does not match the required format: ${problems}`);
  }

  return result.data;
};

module.exports = {
  triageResultSchema,
  TRIAGE_JSON_SCHEMA,
  parseTriageOutput,
};
