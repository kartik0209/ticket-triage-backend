const { mongoose } = require("../models");
const { logger } = require("../config/logger");

// Health check endpoint
exports.healthCheck = async (req, res) => {
  try {
    const healthCheck = {
      uptime: process.uptime(),
      message: "OK",
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV,
      version: process.env.npm_package_version || "1.0.0",
    };

    // Check database connection
    try {
      // Check MongoDB connection state
      if (mongoose.connection.readyState === 1) {
        healthCheck.database = "connected";
        healthCheck.databaseState = "ready";
      } else {
        healthCheck.database = "disconnected";
        healthCheck.databaseState = mongoose.connection.readyState;
      }
    } catch (error) {
      healthCheck.database = "disconnected";
      healthCheck.databaseState = "error";
      healthCheck.error = error.message;
    }

    // Check memory usage
    const memUsage = process.memoryUsage();
    healthCheck.memory = {
      rss: `${Math.round(memUsage.rss / 1024 / 1024)} MB`,
      heapTotal: `${Math.round(memUsage.heapTotal / 1024 / 1024)} MB`,
      heapUsed: `${Math.round(memUsage.heapUsed / 1024 / 1024)} MB`,
      external: `${Math.round(memUsage.external / 1024 / 1024)} MB`,
    };

    // Add MongoDB-specific information if connected
    if (mongoose.connection.readyState === 1) {
      healthCheck.mongodb = {
        host: mongoose.connection.host,
        port: mongoose.connection.port,
        name: mongoose.connection.name,
        collections: Object.keys(mongoose.connection.collections).length,
        models: Object.keys(mongoose.connection.models).length,
      };
    }

    const statusCode = healthCheck.database === "connected" ? STATUS_CODES.SUCCESS : STATUS_CODES.SERVICE_UNAVAILABLE;
    
    return res.handler.response(
      statusCode,
      healthCheck.database === "connected" ? "System is healthy" : "System is unhealthy",
      healthCheck
    );
  } catch (error) {
    logger.error("Health check failed", error);
    return res.handler.response(
      STATUS_CODES.SERVICE_UNAVAILABLE,
      "Health check failed"
    );
  }
};

// Readiness probe
exports.readinessCheck = async (req, res) => {
  try {
    // Check if MongoDB is ready
    if (mongoose.connection.readyState === 1) {
      return res.handler.response(
        STATUS_CODES.SUCCESS,
        "System is ready",
        {
          status: "ready",
          database: "connected",
          timestamp: new Date().toISOString(),
        }
      );
    } else {
      return res.handler.response(
        STATUS_CODES.SERVICE_UNAVAILABLE,
        "System is not ready",
        {
          status: "not ready",
          database: "disconnected",
          databaseState: mongoose.connection.readyState,
          timestamp: new Date().toISOString(),
        }
      );
    }
  } catch (error) {
    logger.error("Readiness check failed", error);
    return res.handler.response(
      STATUS_CODES.SERVICE_UNAVAILABLE,
      "Readiness check failed",
      {
        status: "not ready",
        database: "error",
        error: error.message,
        timestamp: new Date().toISOString(),
      }
    );
  }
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
