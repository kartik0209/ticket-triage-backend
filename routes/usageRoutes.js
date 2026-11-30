const express = require("express");
const validate = require("../middlewares/validate");
const { getDailyUsage } = require("../controllers/usageController");
const { dailyUsageQuerySchema } = require("../validators/usageValidator");

const createUsageRoutes = () => {
  const router = express.Router();
  router.get("/daily", validate({ query: dailyUsageQuerySchema }), getDailyUsage);
  return router;
};

module.exports = { createUsageRoutes };
