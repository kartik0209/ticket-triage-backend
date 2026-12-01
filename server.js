const path = require("path");
const dotenv = require("dotenv");

// Load environment variables
dotenv.config({ path: path.resolve(process.cwd(), ".env"), quiet: true });

// Required after dotenv so the database pool sees DATABASE_URL
const { createApp } = require("./app");
const { pool, connectDB } = require("./config/dbConfig");
const { logger } = require("./config/logger");
const { createProvider } = require("./triage/providers");
const { createEmbedder } = require("./duplicates/embedders");
const { loadWorkerConfig } = require("./worker/config");
const { createWorker } = require("./worker/worker");

const PORT = process.env.PORT || 7000;
const SHUTDOWN_TIMEOUT_MS = 30_000;

// RUN_WORKER=true also runs the worker inside this process. Meant for hosting
// with a single service (e.g. Render's free plan, which has no background
// workers). Normally the worker runs as its own process: `npm run worker`.
const shouldRunWorker = () => (process.env.RUN_WORKER || "").trim().toLowerCase() === "true";

const start = async () => {
  // Check every setting before starting anything: no API_KEY means no server,
  // never an unprotected one; a bad model setting stops the worker from starting
  const app = createApp(process.env);
  const worker = shouldRunWorker()
    ? createWorker({
      provider: createProvider(process.env),
      embedder: createEmbedder(process.env),
      config: loadWorkerConfig(process.env),
      logger,
    })
    : null;

  await connectDB();

  const server = app.listen(PORT, () => {
    logger.info(`Server running on http://localhost:${PORT}`);
    logger.info(`Health check available at http://localhost:${PORT}/api/health`);
    logger.info(`Environment: ${process.env.NODE_ENV || "development"}`);
  });

  const workerDone = worker ? worker.run() : Promise.resolve();
  if (worker) logger.info("Worker running inside the API process (RUN_WORKER=true)");

  // Graceful shutdown: stop accepting requests and claiming tickets, let the
  // tickets in progress finish, then close the database pool
  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    logger.info(`${signal} received, shutting down gracefully`);

    // If something hangs, exit anyway: unfinished tickets are retried when their lease expires
    setTimeout(() => {
      logger.warn("Shutdown timed out; exiting");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();

    worker?.stop();
    await Promise.all([new Promise((resolve) => server.close(resolve)), workerDone]);
    await pool.end();
    process.exit(0);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
};

start().catch((err) => {
  logger.error("Server startup failed", { error: err.message || err.code });
  process.exit(1);
});
