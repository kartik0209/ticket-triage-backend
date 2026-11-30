const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");

dotenv.config({ path: path.resolve(process.cwd(), ".env"), quiet: true });

const { pool } = require("../config/dbConfig");
const { logger } = require("../config/logger");

const MIGRATIONS_DIR = path.join(__dirname, "migrations");

// Any fixed number works, as long as every process that runs migrations uses the same one
const MIGRATION_LOCK_ID = 727274;

/**
 * Applies every .sql file in db/migrations that has not been applied yet, in
 * filename order. Each file runs in its own transaction, so it is applied
 * completely or not at all. Returns the names of the files it applied.
 */
const runMigrations = async () => {
  const client = await pool.connect();

  try {
    // If several processes start together (e.g. api + worker), only one migrates at a time
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       TEXT        PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const { rows } = await client.query("SELECT name FROM schema_migrations");
    const applied = new Set(rows.map((row) => row.name));

    const pending = fs.readdirSync(MIGRATIONS_DIR)
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .filter((file) => !applied.has(file));

    if (pending.length === 0) {
      logger.info("Database is up to date, no migrations to apply");
      return [];
    }

    for (const file of pending) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");

      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        logger.info(`Applied migration ${file}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${err.message}`);
      }
    }

    return pending;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID]).catch(() => {});
    client.release();
  }
};

// Run directly with `npm run migrate`
if (require.main === module) {
  runMigrations()
    .then(() => pool.end())
    .catch(async (err) => {
      // Connection-refused errors are AggregateErrors with an empty message; fall back to the code
      logger.error("Migration failed", { error: err.message || err.code });
      await pool.end();
      process.exit(1);
    });
}

module.exports = { runMigrations };
