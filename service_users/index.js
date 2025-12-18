const express = require("express");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");
const { z } = require("zod");
const pino = require("pino");
const pinoHttp = require("pino-http");
const { v4: uuidv4 } = require("uuid");

const logger = pino({ level: process.env.LOG_LEVEL || "info" });
const httpLogger = pinoHttp({
  logger,
  genReqId: (req) => req.headers["x-request-id"] || uuidv4(),
});

const app = express();
const PORT = process.env.PORT || 3001;

// Database connection
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

// Initialize database
const initDB = async () => {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email VARCHAR(255) UNIQUE NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        name VARCHAR(255) NOT NULL,
        roles TEXT[] DEFAULT ARRAY['user']::TEXT[],
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      
      CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    `);

    // Create admin user if not exists
    const adminEmail = "admin@example.com";
    const adminPassword = await bcrypt.hash("Admin123!", 10);

    await client.query(
      "INSERT INTO users (email, password_hash, name, roles) VALUES ($1, $2, $3, $4) ON CONFLICT (email) DO NOTHING",
      [adminEmail, adminPassword, "Administrator", ["admin", "user"]]
    );

    logger.info("Database initialized");
  } catch (error) {
    logger.error("Database initialization failed:", error);
  } finally {
    client.release();
  }
};

// Validation schemas
const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(2),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

const updateProfileSchema = z.object({
  name: z.string().min(2).optional(),
});

// Middleware
app.use(httpLogger);
app.use(express.json());

// Request ID middleware
app.use((req, res, next) => {
  req.id = req.headers["x-request-id"] || uuidv4();
  next();
});

// Auth middleware
const authorize = (roles = []) => {
  return (req, res, next) => {
    const userRoles = req.headers["x-user-roles"]?.split(",") || [];

    if (roles.length === 0 || roles.some((role) => userRoles.includes(role))) {
      return next();
    }

    return res.status(403).json({
      success: false,
      error: {
        code: "FORBIDDEN",
        message: "Insufficient permissions",
      },
    });
  };
};

// Routes

// Register
app.post("/register", async (req, res) => {
  try {
    const validatedData = registerSchema.parse(req.body);

    const { email, password, name } = validatedData;

    // Check if user exists
    const existingUser = await pool.query(
      "SELECT id FROM users WHERE email = $1",
      [email]
    );

    if (existingUser.rows.length > 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: "USER_EXISTS",
          message: "User with this email already exists",
        },
      });
    }

    // Hash password
    const passwordHash = await bcrypt.hash(password, 10);
    const userId = uuidv4();

    // Create user
    await pool.query(
      `INSERT INTO users (id, email, password_hash, name) 
       VALUES ($1, $2, $3, $4)`,
      [userId, email, passwordHash, name]
    );

    res.status(201).json({
      success: true,
      data: {
        userId,
        email,
        name,
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: {
          code: "VALIDATION_ERROR",
          message: error.errors[0].message,
        },
      });
    }

    logger.error(error);
    res.status(500).json({
      success: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Registration failed",
      },
    });
  }
});

// Login
app.post("/login", async (req, res) => {
  try {
    const validatedData = loginSchema.parse(req.body);

    const { email, password } = validatedData;

    // Find user
    const result = await pool.query("SELECT * FROM users WHERE email = $1", [
      email,
    ]);

    if (result.rows.length === 0) {
      return res.status(401).json({
        success: false,
        error: {
          code: "INVALID_CREDENTIALS",
          message: "Invalid email or password",
        },
      });
    }

    const user = result.rows[0];

    // Verify password
    const validPassword = await bcrypt.compare(password, user.password_hash);

    if (!validPassword) {
      return res.status(401).json({
        success: false,
        error: {
          code: "INVALID_CREDENTIALS",
          message: "Invalid email or password",
        },
      });
    }

    // Generate JWT
    const token = jwt.sign(
      {
        userId: user.id,
        email: user.email,
        roles: user.roles,
      },
      process.env.JWT_SECRET,
      { expiresIn: "24h" }
    );

    res.json({
      success: true,
      data: {
        token,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          roles: user.roles,
        },
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: {
          code: "VALIDATION_ERROR",
          message: error.errors[0].message,
        },
      });
    }

    logger.error(error);
    res.status(500).json({
      success: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Login failed",
      },
    });
  }
});

// Get current profile
app.get("/profile", authorize(), async (req, res) => {
  try {
    const userId = req.headers["x-user-id"];

    const result = await pool.query(
      "SELECT id, email, name, roles, created_at, updated_at FROM users WHERE id = $1",
      [userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: {
          code: "USER_NOT_FOUND",
          message: "User not found",
        },
      });
    }

    res.json({
      success: true,
      data: result.rows[0],
    });
  } catch (error) {
    logger.error(error);
    res.status(500).json({
      success: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Failed to fetch profile",
      },
    });
  }
});

// Update profile
app.put("/profile", authorize(), async (req, res) => {
  try {
    const validatedData = updateProfileSchema.parse(req.body);
    const userId = req.headers["x-user-id"];

    const { name } = validatedData;

    await pool.query(
      "UPDATE users SET name = COALESCE($1, name), updated_at = CURRENT_TIMESTAMP WHERE id = $2",
      [name, userId]
    );

    const result = await pool.query(
      "SELECT id, email, name, roles, created_at, updated_at FROM users WHERE id = $1",
      [userId]
    );

    res.json({
      success: true,
      data: result.rows[0],
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: {
          code: "VALIDATION_ERROR",
          message: error.errors[0].message,
        },
      });
    }

    logger.error(error);
    res.status(500).json({
      success: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Failed to update profile",
      },
    });
  }
});

// Admin: List users
app.get("/users", authorize(["admin"]), async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const offset = (page - 1) * limit;

    // Get total count
    const countResult = await pool.query("SELECT COUNT(*) FROM users");
    const total = parseInt(countResult.rows[0].count);

    // Get users
    const result = await pool.query(
      `SELECT id, email, name, roles, created_at, updated_at 
       FROM users 
       ORDER BY created_at DESC 
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    res.json({
      success: true,
      data: {
        users: result.rows,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit),
        },
      },
    });
  } catch (error) {
    logger.error(error);
    res.status(500).json({
      success: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Failed to fetch users",
      },
    });
  }
});

// Health check
app.get("/health", (req, res) => {
  res.json({ status: "OK", service: "users" });
});

// Error handling
app.use((err, req, res, next) => {
  logger.error(err);
  res.status(500).json({
    success: false,
    error: {
      code: "INTERNAL_ERROR",
      message: "Internal server error",
    },
  });
});

// Initialize and start
initDB().then(() => {
  app.listen(PORT, () => {
    logger.info(`Users service running on port ${PORT}`);
  });
});
