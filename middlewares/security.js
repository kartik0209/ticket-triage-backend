const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { body, validationResult } = require("express-validator");
const { DISCOUNT_TYPE_VALUES, OFFER_TYPE_VALUES, CARD_NETWORK_VALUES } = require("../utils/enums");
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

// Rate limiting middleware
const createRateLimit = (windowMs, max, message) => {
  return rateLimit({
    windowMs,
    max,
    message: {
      error: message,
      retryAfter: Math.ceil(windowMs / 1000),
    },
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

// General rate limiting
const generalRateLimit = createRateLimit(
  parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000, // 15 minutes
  parseInt(process.env.RATE_LIMIT_MAX_REQUESTS) || 100000, // 100 requests per window
  "Too many requests from this IP, please try again later"
);

// Auth rate limiting (stricter)
const authRateLimit = createRateLimit(
  15 * 60 * 1000, // 15 minutes
  10, // 10 attempts per window
  "Too many authentication attempts, please try again later"
);

// Input validation middleware
const validateInput = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.handler.response(
      STATUS_CODES.VALIDATION_ERROR,
      "Validation failed",
      { details: errors.array() }
    );
  }
  next();
};

// Admin user validation
const validateAdminUser = [
  body("email")
    .isEmail()
    .normalizeEmail()
    .withMessage("Valid email is required"),
  body("password_hash")
    .isLength({ min: 8 })
    .withMessage("Password must be at least 8 characters long")
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/)
    .withMessage("Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character"),
  body("name")
    .notEmpty()
    .trim()
    .isLength({ min: 2, max: 50 })
    .withMessage("Name must be between 2 and 50 characters"),
  body("role_id")
    .isUUID()
    .withMessage("Valid role ID is required"),
  body("phone")
    .optional({ checkFalsy: true })
    .isMobilePhone()
    .withMessage("Valid phone number is required"),
  validateInput,
];

// Login validation
const validateLogin = [
  body("email")
    .isEmail()
    .normalizeEmail()
    .withMessage("Valid email is required"),
  body("password")
    .notEmpty()
    .withMessage("Password is required"),
  validateInput,
];

// Password reset validation
const validatePasswordReset = [
  body("token")
    .notEmpty()
    .withMessage("Reset token is required"),
  body("newPassword")
    .isLength({ min: 8 })
    .withMessage("Password must be at least 8 characters long")
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/)
    .withMessage("Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character"),
  validateInput,
];



module.exports = {
  securityHeaders,
  generalRateLimit,
  authRateLimit,
  validateAdminUser,
  validateLogin,
  validatePasswordReset
};
