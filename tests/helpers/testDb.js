// Integration tests run against a real PostgreSQL, inside a throwaway schema
// created for each test file: they build their own tables there, never touch
// the tables the app uses, and drop everything at the end.
//
// Enable them by setting TEST_DATABASE_URL (in .env or the shell). Without it
// they are skipped, so `npm test` still works with no database at all.
//
// Require this file FIRST in a test file: it must set the environment before
// the app's database pool and logger are loaded.
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env"), quiet: true });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const SCHEMA = `test_${process.pid}_${Date.now()}`;

if (TEST_DATABASE_URL) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  // node-postgres passes PGOPTIONS to the server: every connection the app's
  // pool opens uses the test schema, so the app code runs unchanged. The test
  // schema comes first, so every table is created and read there; public comes
  // second only so the shared pgvector extension (its vector type) is found.
  process.env.PGOPTIONS = `-c search_path=${SCHEMA},public`;
}
// Keep test output readable
process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL || "error";

const skipReason = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const { pool } = require("../../config/dbConfig");
const { runMigrations } = require("../../db/migrate");

/** Creates the throwaway schema and applies the real migrations to it. */
const createTestSchema = async () => {
  await pool.query(`CREATE SCHEMA ${SCHEMA}`);
  await runMigrations();
};

/** Drops the schema with everything in it, and closes the pool. */
const dropTestSchema = async () => {
  await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await pool.end();
};

/** Empties every table between tests. */
const resetTables = () => pool.query("TRUNCATE tickets, triage_cache, llm_calls RESTART IDENTITY");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = { pool, SCHEMA, skipReason, createTestSchema, dropTestSchema, resetTables, sleep };
