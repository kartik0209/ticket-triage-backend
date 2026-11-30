const { isDBHealthy } = require("../config/dbConfig");

const toMB = (bytes) => `${Math.round(bytes / 1024 / 1024)} MB`;

// Health check endpoint
exports.healthCheck = async (req, res) => {
  const dbHealthy = await isDBHealthy();
  const memUsage = process.memoryUsage();

  const healthCheck = {
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV,
    version: process.env.npm_package_version || "1.0.0",
    database: dbHealthy ? "connected" : "disconnected",
    memory: {
      rss: toMB(memUsage.rss),
      heapTotal: toMB(memUsage.heapTotal),
      heapUsed: toMB(memUsage.heapUsed),
      external: toMB(memUsage.external),
    },
  };

  return res.handler.response(
    dbHealthy ? STATUS_CODES.SUCCESS : STATUS_CODES.SERVICE_UNAVAILABLE,
    dbHealthy ? "System is healthy" : "System is unhealthy",
    healthCheck
  );
};

// Readiness probe
exports.readinessCheck = async (req, res) => {
  const dbHealthy = await isDBHealthy();

  return res.handler.response(
    dbHealthy ? STATUS_CODES.SUCCESS : STATUS_CODES.SERVICE_UNAVAILABLE,
    dbHealthy ? "System is ready" : "System is not ready",
    {
      status: dbHealthy ? "ready" : "not ready",
      database: dbHealthy ? "connected" : "disconnected",
      timestamp: new Date().toISOString(),
    }
  );
};

// Liveness probe
exports.livenessCheck = (req, res) => {
  return res.handler.response(
    STATUS_CODES.SUCCESS,
    "System is alive",
    {
      status: "alive",
      timestamp: new Date().toISOString(),
    }
  );
};
