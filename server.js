const path = require("path");
const dotenv = require("dotenv");

// Load environment variables
dotenv.config({ path: path.resolve(process.cwd(), ".env"), quiet: true });

// Required after dotenv so the database pool sees DATABASE_URL
const { createApp } = require("./app");
const { pool, connectDB } = require("./config/dbConfig");
const { logger } = require("./config/logger");

const PORT = process.env.PORT || 7000;

const start = async () => {
  // Checks the settings first: no API_KEY means no server, never an unprotected one
  const app = createApp(process.env);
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
