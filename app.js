// Builds the Express app without starting it, so tests can use it directly.
// server.js loads the environment, connects to the database and listens.
require("./config/globals");

const express = require("express");
const router = require("./routes");
const { setupMiddleware, setupErrorHandlers } = require("./middleware");

const app = express();

setupMiddleware(app);
app.use("/api", router);
setupErrorHandlers(app);

module.exports = app;
