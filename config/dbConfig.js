const { Pool } = require("pg");
const { logger } = require("./logger");

// PostgreSQL connection pool
const pool = new Pool({
  connectionString: process.env.DATABASE_URL || "postgres://postgres:postgres@localhost:5432/ticket_triage",
  max: parseInt(process.env.DB_POOL_MAX, 10) || 10,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30000,
});

// Errors on idle clients (e.g. the DB restarts) must not crash the process
pool.on("error", (err) => {
  logger.error("PostgreSQL pool error", { error: err.message });
});

// Fails fast at startup if the database is unreachable
const connectDB = async () => {
  try {
    await pool.query("SELECT 1");
  } catch (err) {
    // Connection-refused errors are AggregateErrors with an empty message; fall back to the code
    throw new Error(`Could not connect to PostgreSQL: ${err.message || err.code}`);
  }
  logger.info("PostgreSQL connection established successfully");
};

const isDBHealthy = async () => {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
};

module.exports = { pool, connectDB, isDBHealthy };
