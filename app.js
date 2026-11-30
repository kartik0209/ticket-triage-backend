// Builds the Express app without starting it, so tests can use it directly.
// server.js loads the environment, connects to the database and listens.
require("./config/globals");

const express = require("express");
const { createRouter } = require("./routes");
const { setupMiddleware, setupErrorHandlers } = require("./middleware");
const { loadApiConfig } = require("./config/apiConfig");

/** Throws if the API settings (e.g. API_KEY) are missing or invalid. */
const createApp = (env = process.env) => {
  const config = loadApiConfig(env);
  const app = express();

  setupMiddleware(app);
  app.use("/api", createRouter(config));
  setupErrorHandlers(app);

  return app;
};

module.exports = { createApp };
