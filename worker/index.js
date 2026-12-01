// Worker process entry point: `npm run worker`. Runs separately from the API,
// so each can be scaled on its own. Start as many workers as you like: the
// claim query guarantees no ticket is processed by two of them at once.
const path = require("path");
const dotenv = require("dotenv");

dotenv.config({ path: path.resolve(process.cwd(), ".env"), quiet: true });

const { pool, connectDB } = require("../config/dbConfig");
const { logger } = require("../config/logger");
const { createProvider } = require("../triage/providers");
const { createEmbedder } = require("../duplicates/embedders");
const { loadWorkerConfig } = require("./config");
const { createWorker } = require("./worker");

const SHUTDOWN_TIMEOUT_MS = 30_000;

const start = async () => {
  const config = loadWorkerConfig(process.env);
  const provider = createProvider(process.env);
  const embedder = createEmbedder(process.env); // null when DUPLICATE_DETECTION=false
  await connectDB();

  const worker = createWorker({ provider, embedder, config, logger });

  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    logger.info(`${signal} received: finishing ${worker.inFlightCount} ticket(s) in progress, claiming no new ones`);

    // If a ticket hangs, exit anyway: its lease expires and another worker retries it
    setTimeout(() => {
      logger.warn("Shutdown timed out; exiting with tickets still in progress");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();

    worker.stop();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  await worker.run();
  await pool.end();
};

start().catch((err) => {
  logger.error("Worker failed to start", { error: err.message || err.code });
  process.exit(1);
});
