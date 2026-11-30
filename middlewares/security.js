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

// Rate limiting middleware factory
const createRateLimit = (windowMs, max, message) => {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      return res.handler.response(
        STATUS_CODES.TOO_MANY_REQUESTS,
        message,
        { retryAfter: Math.ceil(windowMs / 1000) }
      );
    },
  });
};

module.exports = {
  securityHeaders,
  createRateLimit,
};
