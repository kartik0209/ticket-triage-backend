const { z } = require("zod");
const { TICKET_STATUSES, CATEGORIES, PRIORITIES, LIMITS } = require("../utils/constants");
const { decodeCursor } = require("../utils/cursor");

// "<field> is required" when missing, "<field> must be a string" for any other type
const requiredString = (field) =>
  z.string({
    error: (issue) => (issue.input === undefined ? `${field} is required` : `${field} must be a string`),
  });

const oneOf = (field, values) => `${field} must be one of: ${values.join(", ")}`;

// POST /api/tickets
const createTicketSchema = z.strictObject(
  {
    subject: requiredString("subject")
      .trim()
      .min(1, "subject must not be empty")
      .max(LIMITS.SUBJECT_MAX, `subject must be at most ${LIMITS.SUBJECT_MAX} characters`),
    body: requiredString("body")
      .trim()
      .min(1, "body must not be empty")
      .max(LIMITS.BODY_MAX, `body must be at most ${LIMITS.BODY_MAX} characters`),
    customerEmail: requiredString("customerEmail")
      .trim()
      .toLowerCase()
      .max(LIMITS.EMAIL_MAX, `customerEmail must be at most ${LIMITS.EMAIL_MAX} characters`)
      .pipe(z.email("customerEmail must be a valid email address")),
  },
  {
    // Only replace the "not an object" message; unknown keys keep Zod's own message
    error: (issue) => (issue.code === "invalid_type" ? "Request body must be a JSON object" : undefined),
  }
);

// GET /api/tickets/:id
const ticketIdParamsSchema = z.object({
  id: z.uuid("id must be a valid UUID"),
});

// GET /api/tickets?status=&category=&priority=&limit=&cursor=
const listTicketsQuerySchema = z.strictObject({
  status: z.enum(TICKET_STATUSES, oneOf("status", TICKET_STATUSES)).optional(),
  category: z.enum(CATEGORIES, oneOf("category", CATEGORIES)).optional(),
  priority: z.enum(PRIORITIES, oneOf("priority", PRIORITIES)).optional(),
  // true: only likely duplicates; false: hide them
  isDuplicate: z
    .enum(["true", "false"], "isDuplicate must be true or false")
    .transform((value) => value === "true")
    .optional(),
  limit: z.coerce
    .number("limit must be a number")
    .int("limit must be a whole number")
    .min(1, "limit must be at least 1")
    .max(LIMITS.PAGE_SIZE_MAX, `limit must be at most ${LIMITS.PAGE_SIZE_MAX}`)
    .default(LIMITS.PAGE_SIZE_DEFAULT),
  cursor: z
    .string()
    .transform((value, ctx) => {
      const decoded = decodeCursor(value);
      if (!decoded) {
        ctx.issues.push({ code: "custom", message: "cursor is invalid", input: value });
        return z.NEVER;
      }
      return decoded;
    })
    .optional(),
});

module.exports = {
  createTicketSchema,
  ticketIdParamsSchema,
  listTicketsQuerySchema,
};
