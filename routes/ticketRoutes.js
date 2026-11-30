const express = require("express");
const validate = require("../middlewares/validate");
const { createSubmitRateLimit } = require("../middlewares/security");
const { createTicket, getTicket, listTickets } = require("../controllers/ticketController");
const {
  createTicketSchema,
  ticketIdParamsSchema,
  listTicketsQuerySchema,
} = require("../validators/ticketValidator");

const createTicketRoutes = ({ submitRateLimitPerMinute }) => {
  const router = express.Router();

  // The rate limit runs before validation, so invalid requests count too
  router.post("/", createSubmitRateLimit(submitRateLimitPerMinute), validate({ body: createTicketSchema }), createTicket);
  router.get("/", validate({ query: listTicketsQuerySchema }), listTickets);
  router.get("/:id", validate({ params: ticketIdParamsSchema }), getTicket);

  return router;
};

module.exports = { createTicketRoutes };
