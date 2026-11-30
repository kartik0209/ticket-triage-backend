const usageService = require("../services/usageService");

// GET /api/usage/daily?days=7
exports.getDailyUsage = async (req, res) => {
  const { days } = req.validated.query;
  const daily = await usageService.getDailyUsage(days);

  return res.handler.response(STATUS_CODES.SUCCESS, "Usage fetched successfully", {
    days,
    timezone: "UTC",
    daily,
  });
};
