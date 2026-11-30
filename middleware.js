const express = require("express");
const bodyParser = require("body-parser");
const cors = require("cors");
const compression = require("compression");
const ResponseHandler = require("./config/responseHandler");
const { securityHeaders, generalRateLimit } = require("./middlewares/security");
const { requestLogger, errorLogger } = require("./config/logger");

const setupMiddleware = (app) => {
    // Security headers
    app.use(securityHeaders);
    
    // Compression
    app.use(compression());
    
    // Rate limiting
    // app.use(generalRateLimit);
    
    // Request logging
    app.use(requestLogger);
    
    // Body parsing with reasonable limits
    app.use(bodyParser.json({ 
        limit: process.env.MAX_FILE_SIZE || "10mb",
        verify: (req, res, buf) => {
            try {
                JSON.parse(buf);
            } catch (e) {
                res.status(400).json({ error: "Invalid JSON" });
                throw new Error("Invalid JSON");
            }
        }
    }));
    app.use(bodyParser.urlencoded({ 
        limit: process.env.MAX_FILE_SIZE || "10mb", 
        extended: true 
    }));
    
    // CORS configuration
    const corsOptions = {
        origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(",") : "*",
        credentials: true,
        optionsSuccessStatus: 200,
        methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
    };
    app.use(cors(corsOptions));
    
    // Response handler
    app.use((req, res, next) => {
        res.handler = new ResponseHandler(req, res);
        next();
    });
    
    // Error handling
    app.use((err, req, res, next) => {
        if (res.headersSent) {
            return next(err);
        }
        
        // Log error
        errorLogger(err, req, res, next);
        
        // Send error response
        if (err.name === "ValidationError") {
            return res.handler.response(STATUS_CODES.VALIDATION_ERROR, err.message);
        }
        
        if (err.name === "UnauthorizedError") {
            return res.handler.response(STATUS_CODES.UNAUTHORIZED, "Unauthorized access");
        }
        
        // Default server error
        const message = process.env.NODE_ENV === "production" 
            ? "Internal server error" 
            : err.message;
            
        return res.handler.response(STATUS_CODES.SERVER_ERROR, message);
    });
};

module.exports = setupMiddleware;