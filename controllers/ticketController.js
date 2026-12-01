const ticketService = require("../services/ticketService");
const { TICKET_STATUS } = require("../utils/constants");

// The API shape of a ticket (camelCase, triage result grouped together)
const formatTicket = (row, { includeBody = true } = {}) => ({
  id: row.id,
  subject: row.subject,
  ...(includeBody && { body: row.body }),
  customerEmail: row.customer_email,
  status: row.status,
  triage: row.status === TICKET_STATUS.TRIAGED
    ? {
      category: row.category,
      priority: row.priority,
      summary: row.summary,
      source: row.triage_source,
      model: row.triage_model,
      promptVersion: row.prompt_version,
      triagedAt: row.triaged_at,
    }
    : null,
  // A likely duplicate of an earlier ticket from the same customer
  duplicateOf: row.duplicate_of ? { id: row.duplicate_of, similarity: row.duplicate_similarity } : null,
  // Later tickets linked to this one (single-ticket query only)
  ...(row.duplicate_ids !== undefined && { duplicates: row.duplicate_ids }),
  // Only the single-ticket query loads usage; the list leaves it out to stay cheap
  ...(row.model_calls !== undefined && {
    usage: { modelCalls: row.model_calls, inputTokens: row.input_tokens, outputTokens: row.output_tokens },
  }),
  attempts: row.attempts,
  nextAttemptAt: row.status === TICKET_STATUS.PENDING ? row.next_attempt_at : null,
  lastError: row.last_error,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

// POST /api/tickets: store and queue; respond 202 without waiting for the model
exports.createTicket = async (req, res) => {
  const ticket = await ticketService.createTicket(req.validated.body);

  res.location(`${req.baseUrl}/${ticket.id}`);
  return res.handler.response(
    STATUS_CODES.ACCEPTED,
    "Ticket received and queued for triage",
    { id: ticket.id, status: ticket.status, createdAt: ticket.created_at }
  );
};

// GET /api/tickets/:id
exports.getTicket = async (req, res) => {
  const ticket = await ticketService.getTicketById(req.validated.params.id);

  if (!ticket) {
    return res.handler.response(STATUS_CODES.NOT_FOUND, "Ticket not found");
  }

  return res.handler.response(STATUS_CODES.SUCCESS, "Ticket fetched successfully", formatTicket(ticket));
};

// GET /api/tickets?status=&category=&priority=&limit=&cursor=
exports.listTickets = async (req, res) => {
  const { items, nextCursor } = await ticketService.listTickets(req.validated.query);

  return res.handler.response(STATUS_CODES.SUCCESS, "Tickets fetched successfully", {
    // The list leaves out the body to keep pages small; GET /tickets/:id has it
    items: items.map((row) => formatTicket(row, { includeBody: false })),
    nextCursor,
  });
};
