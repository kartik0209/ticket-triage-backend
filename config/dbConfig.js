const mongoose = require("mongoose");

// MongoDB connection options
const mongoOptions = {
  maxPoolSize: 10,
  serverSelectionTimeoutMS: 5000,
  socketTimeoutMS: 45000,
  family: 4,
  bufferCommands: false,
};

const connectDB = async () => {
  try {
    const mongoURI = process.env.MONGODB_URI || "mongodb://localhost:27017/boson-water-supply"
    console.log("==============>",mongoURI)
    await mongoose.connect(mongoURI, mongoOptions);
    console.log("✅ MongoDB connection established successfully");
    console.log("NODE_ENV:", process.env.NODE_ENV);

    // Connection events
    mongoose.connection.on('error', (err) => {
      console.error('MongoDB connection error:', err);
    });

    mongoose.connection.on('disconnected', () => {
      console.log('MongoDB disconnected');
    });

  } catch (error) {
    console.log(error);
    console.log("⚠️  MongoDB not available - running in development mode without database");
    console.log("💡 To enable database features, start MongoDB and update your .env file");
    console.log("🔧 Server will start without database connection");
    // Don't exit in development mode - continue without database
  }
};

// Graceful shutdown
process.on("SIGINT", async () => {
  try {
    await mongoose.connection.close();
    console.log("MongoDB connection closed");
    process.exit(0);
  } catch (error) {
    console.error("Error closing MongoDB connection:", error);
    process.exit(1);
  }
});

module.exports = { mongoose, connectDB };
