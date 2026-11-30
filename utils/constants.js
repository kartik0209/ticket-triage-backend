// Single source of truth for allowed values. These must match the CHECK
// constraints in db/migrations/001_init.sql.

const TICKET_STATUS = Object.freeze({
  PENDING: "pending",          // waiting for a worker
  PROCESSING: "processing",    // a worker holds the lease and is triaging it
  TRIAGED: "triaged",          // done: a valid result is stored
  NEEDS_REVIEW: "needs_review", // the model kept returning invalid output; a human must look
  FAILED: "failed",            // gave up after repeated provider errors
});

const TICKET_STATUSES = Object.freeze(Object.values(TICKET_STATUS));

const CATEGORIES = Object.freeze(["billing", "technical", "account", "feedback", "other"]);

const PRIORITIES = Object.freeze(["low", "medium", "high", "urgent"]);

const LIMITS = Object.freeze({
  SUBJECT_MAX: 200,
  BODY_MAX: 10000,
  EMAIL_MAX: 320,
  SUMMARY_MAX: 500,
  PAGE_SIZE_DEFAULT: 20,
  PAGE_SIZE_MAX: 100,
});

module.exports = {
  TICKET_STATUS,
  TICKET_STATUSES,
  CATEGORIES,
  PRIORITIES,
  LIMITS,
};
