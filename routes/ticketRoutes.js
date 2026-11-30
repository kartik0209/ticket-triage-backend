const express = require("express");
const validate = require("../middlewares/validate");
const { createTicket, getTicket, listTickets } = require("../controllers/ticketController");
const {
  createTicketSchema,
  ticketIdParamsSchema,
  listTicketsQuerySchema,
} = require("../validators/ticketValidator");

const router = express.Router();

router.post("/", validate({ body: createTicketSchema }), createTicket);
router.get("/", validate({ query: listTicketsQuerySchema }), listTickets);
router.get("/:id", validate({ params: ticketIdParamsSchema }), getTicket);

module.exports = router;
