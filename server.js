const path = require("path");
const dotenv = require("dotenv");

// Load environment variables
dotenv.config({ path: path.resolve(process.cwd(), ".env"), quiet: true });

require("./config/globals");

const express = require("express");
const router = require("./routes");
const { setupMiddleware, setupErrorHandlers } = require("./middleware");
const { pool, connectDB } = require("./config/dbConfig");
const { logger } = require("./config/logger");

const app = express();
const PORT = process.env.PORT || 7000;

setupMiddleware(app);
app.use("/api", router);
setupErrorHandlers(app);

const start = async () => {
  await connectDB();

  const server = app.listen(PORT, () => {
    logger.info(`Server running on http://localhost:${PORT}`);
    logger.info(`Health check available at http://localhost:${PORT}/api/health`);
    logger.info(`Environment: ${process.env.NODE_ENV || "development"}`);
  });

  // Graceful shutdown: stop accepting requests, then close the DB pool
  const shutdown = (signal) => {
    logger.info(`${signal} received, shutting down gracefully`);
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
};

start().catch((err) => {
  logger.error("Server startup failed", { error: err.message });
  process.exit(1);
});
