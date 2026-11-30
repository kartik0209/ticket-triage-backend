/**
 * Validates parts of the request with Zod schemas, e.g.
 *   validate({ body: createTicketSchema, params: ticketIdParamsSchema })
 *
 * On success the parsed (trimmed, coerced, defaulted) values are put on
 * req.validated.body / .params / .query. Express 5 makes req.query read-only,
 * so the originals are left untouched.
 * On failure it responds 400 with every problem found, not just the first.
 */
const validate = (schemas) => (req, res, next) => {
  const validated = {};
  const errors = [];

  for (const [location, schema] of Object.entries(schemas)) {
    const result = schema.safeParse(req[location]);

    if (result.success) {
      validated[location] = result.data;
    } else {
      for (const issue of result.error.issues) {
        errors.push({
          location,
          field: issue.path.length ? issue.path.join(".") : null,
          message: issue.message,
        });
      }
    }
  }

  if (errors.length) {
    return res.handler.response(STATUS_CODES.BAD_REQUEST, "Validation failed", { errors });
  }

  req.validated = validated;
  return next();
};

module.exports = validate;
