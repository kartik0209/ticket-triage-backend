const express = require("express");
const adminAuthRoutes = require("./adminAuthRoutes");
const adminRoutes = require("./adminRoutes");
const roleRoutes = require("./roleRoutes");
const projectRoutes = require("./projectRoutes");
const { healthCheck, readinessCheck, livenessCheck } = require("../controllers/healthController");

const router = express.Router();

// Health check routes
router.get("/health", healthCheck);
router.get("/ready", readinessCheck);
router.get("/live", livenessCheck);

// Mount routes
router.use("/admin/auth", adminAuthRoutes);
router.use("/admin/users", adminRoutes);
router.use("/admin/roles", roleRoutes);
router.use("/admin/projects", projectRoutes);

module.exports = router;
