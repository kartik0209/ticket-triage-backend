const express = require("express");
const cors = require("cors");
const compression = require("compression");
const ResponseHandler = require("./config/responseHandler");
const { securityHeaders } = require("./middlewares/security");
const { requestLogger, logger } = require("./config/logger");

const setupMiddleware = (app) => {
  // Response handler (attached first so every later middleware can use it)
  app.use((req, res, next) => {
    res.handler = new ResponseHandler(req, res);
    next();
  });

  // Security headers
  app.use(securityHeaders);

  // CORS configuration
  app.use(cors({
    origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(",") : "*",
    optionsSuccessStatus: 200,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
  }));

  // Compression
  app.use(compression());

  // Request logging
  app.use(requestLogger);

  // JSON body parsing
  app.use(express.json({ limit: "1mb" }));
};

// Registered after the routes
const setupErrorHandlers = (app) => {
  // 404 handler
  app.use((req, res) => {
    return res.handler.response(STATUS_CODES.NOT_FOUND, "The requested resource was not found");
  });

  // Error handler
  app.use((err, req, res, next) => {
    if (res.headersSent) {
      return next(err);
    }

    if (err.type === "entity.parse.failed") {
      return res.handler.response(STATUS_CODES.BAD_REQUEST, "Invalid JSON body");
    }

    if (err.type === "entity.too.large") {
      return res.handler.response(STATUS_CODES.PAYLOAD_TOO_LARGE, "Request body is too large");
    }

    logger.error("Unhandled Error", {
      error: err.message,
      stack: err.stack,
      url: req.url,
      method: req.method,
    });

    const message = process.env.NODE_ENV === "production"
      ? "Internal server error"
      : err.message;

    return res.handler.response(STATUS_CODES.SERVER_ERROR, message);
  });
};

module.exports = { setupMiddleware, setupErrorHandlers };
