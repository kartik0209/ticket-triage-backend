const crypto = require("crypto");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

// Security headers middleware
const securityHeaders = helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", "data:", "https:"],
    },
  },
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true,
  },
});

/**
 * Rate limiting middleware factory. Over the limit it responds 429 with a
 * Retry-After header saying how many seconds to wait.
 *
 * The counts live in this process's memory: fine for one API server. With
 * several servers behind a load balancer, each would count separately, so a
 * shared store (Redis, or a Postgres table) would be needed.
 */
const createRateLimit = ({ windowMs, limit, message, keyGenerator }) =>
  rateLimit({
    windowMs,
    limit,
    keyGenerator,
    standardHeaders: "draft-8", // RateLimit and RateLimit-Policy headers
    legacyHeaders: false,
    handler: (req, res) => {
      const resetAt = req.rateLimit?.resetTime?.getTime?.() ?? Date.now() + windowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
      res.set("Retry-After", String(retryAfterSeconds));
      return res.handler.response(STATUS_CODES.TOO_MANY_REQUESTS, message, { retryAfterSeconds });
    },
  });

/**
 * Limits ticket submissions per API key, not per IP: several of a client's
 * servers may share one IP, and one client should not use up another's
 * allowance. Keys are hashed so raw keys are never kept in memory.
 * Runs after requireApiKey, so the key is known to be valid.
 */
const createSubmitRateLimit = (perMinute) =>
  createRateLimit({
    windowMs: 60_000,
    limit: perMinute,
    message: `Too many tickets submitted: the limit is ${perMinute} per minute. Try again later.`,
    keyGenerator: (req) => crypto.createHash("sha256").update(req.get("X-API-Key") || "").digest("hex"),
  });

module.exports = {
  securityHeaders,
  createRateLimit,
  createSubmitRateLimit,
};
