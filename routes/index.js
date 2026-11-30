const express = require("express");
const { healthCheck, readinessCheck, livenessCheck } = require("../controllers/healthController");

const router = express.Router();

// Health check routes
router.get("/health", healthCheck);
router.get("/ready", readinessCheck);
router.get("/live", livenessCheck);

module.exports = router;
