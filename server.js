const dotenv = require("dotenv");
const path = require("path");

// Load environment variables
dotenv.config({ path: path.resolve(process.cwd(), ".env") });

const express = require("express"); 
const cors = require("cors");
const router = require("./routes");
const setupMiddleware = require("./middleware");

// Use MongoDB database configuration
const { connectDB } = require("./config/dbConfig");

require("./config/responseHandler");
require("./config/globals");

const app = express();
const PORT = process.env.PORT || 7000;

// Setup middleware
setupMiddleware(app);

// Routes
app.use("/api", router);

// Development error handler
app.use((err, req, res, next) => {
  console.error("Development Error:", err);
  
  if (res.headersSent) {
    return next(err);
  }
  
  res.status(500).json({
    error: "Internal Server Error",
    message: err.message,
    stack: process.env.NODE_ENV === "development" ? err.stack : undefined,
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: "Not Found",
    message: "The requested resource was not found",
  });
});

// Database Connection
connectDB()
  .then(() => {
    console.log("✅ Development server ready");
    app.listen(PORT, () => {
      console.log(`🚀 Development server running on http://localhost:${PORT}`);
      console.log(`📊 Health check available at http://localhost:${PORT}/api/health`);
      console.log(`🔧 Environment: ${process.env.NODE_ENV || "development"}`);
    });
  })
  .catch((err) => {
    console.error("❌ Server startup failed:", err.message);
    process.exit(1);
  });

// Graceful shutdown
process.on("SIGTERM", () => {
  console.log("SIGTERM received, shutting down gracefully");
  process.exit(0);
});

process.on("SIGINT", () => {
  console.log("SIGINT received, shutting down gracefully");
  process.exit(0);
});
