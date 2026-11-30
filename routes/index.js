const express = require("express");
const requireApiKey = require("../middlewares/apiKey");
const { createTicketRoutes } = require("./ticketRoutes");
const { createUsageRoutes } = require("./usageRoutes");
const { healthCheck, readinessCheck, livenessCheck } = require("../controllers/healthController");

const createRouter = ({ apiKeys, submitRateLimitPerMinute }) => {
  const router = express.Router();

  // Public: hosting platforms call these without credentials
  router.get("/health", healthCheck);
  router.get("/ready", readinessCheck);
  router.get("/live", livenessCheck);

  // Everything below needs a valid X-API-Key header
  const auth = requireApiKey(apiKeys);
  router.use("/tickets", auth, createTicketRoutes({ submitRateLimitPerMinute }));
  router.use("/usage", auth, createUsageRoutes());

  return router;
};

module.exports = { createRouter };
