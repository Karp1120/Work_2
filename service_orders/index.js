const express = require("express");
const { Pool } = require("pg");
const { z } = require("zod");
const pino = require("pino");
const pinoHttp = require("pino-http");
const { v4: uuidv4 } = require("uuid");
const axios = require("axios");

const logger = pino({ level: process.env.LOG_LEVEL || "info" });
const httpLogger = pinoHttp({
  logger,
  genReqId: (req) => req.headers["x-request-id"] || uuidv4(),
});

const app = express();
const PORT = process.env.PORT || 3002;

// Database connection
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

// Initialize database
const initDB = async () => {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TYPE order_status AS ENUM ('created', 'in_progress', 'completed', 'cancelled');
      
      CREATE TABLE IF NOT EXISTS orders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL,
        items JSONB NOT NULL,
        status order_status DEFAULT 'created',
        total_amount DECIMAL(10, 2) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      
      CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders(user_id);
      CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    `);

    logger.info("Orders database initialized");
  } catch (error) {
    logger.error("Database initialization failed:", error);
  } finally {
    client.release();
  }
};

// Validation schemas
const createOrderSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().uuid(),
        name: z.string().min(1),
        quantity: z.number().int().positive(),
        price: z.number().positive(),
      })
    )
    .min(1),
  totalAmount: z.number().positive(),
});

const updateOrderSchema = z.object({
  status: z.enum(["in_progress", "completed", "cancelled"]).optional(),
});

// Middleware
app.use(httpLogger);
app.use(express.json());

// Request ID middleware
app.use((req, res, next) => {
  req.id = req.headers["x-request-id"] || uuidv4();
  next();
});

// Check user exists in users service
const validateUserExists = async (userId) => {
  try {
    const response = await axios.get(
      `${process.env.USERS_SERVICE_URL}/profile`,
      {
        headers: {
          "X-User-ID": userId,
          "X-Request-ID": req.id,
        },
      }
    );
    return response.data.success;
  } catch (error) {
    return false;
  }
};

// Authorization middleware
const authorizeOrderAccess = async (req, res, next) => {
  const userId = req.headers["x-user-id"];
  const userRoles = req.headers["x-user-roles"]?.split(",") || [];
  const orderId = req.params.id;

  // Admins can access any order
  if (userRoles.includes("admin")) {
    return next();
  }

  // Check if user owns the order
  const result = await pool.query("SELECT user_id FROM orders WHERE id = $1", [
    orderId,
  ]);

  if (result.rows.length === 0) {
    return res.status(404).json({
      success: false,
      error: {
        code: "ORDER_NOT_FOUND",
        message: "Order not found",
      },
    });
  }

  if (result.rows[0].user_id !== userId) {
    return res.status(403).json({
      success: false,
      error: {
        code: "FORBIDDEN",
        message: "Access denied to this order",
      },
    });
  }

  next();
};

// Routes

// Create order
app.post("/orders", async (req, res) => {
  try {
    const validatedData = createOrderSchema.parse(req.body);
    const userId = req.headers["x-user-id"];

    // Validate user exists
    const userExists = await validateUserExists(userId);
    if (!userExists) {
      return res.status(404).json({
        success: false,
        error: {
          code: "USER_NOT_FOUND",
          message: "User not found",
        },
      });
    }

    const { items, totalAmount } = validatedData;
    const orderId = uuidv4();

    await pool.query(
      `INSERT INTO orders (id, user_id, items, total_amount, status) 
       VALUES ($1, $2, $3, $4, 'created')`,
      [orderId, userId, JSON.stringify(items), totalAmount]
    );

    // Publish order created event (stub for future message broker)
    logger.info({
      event: "ORDER_CREATED",
      orderId,
      userId,
      totalAmount,
      timestamp: new Date().toISOString(),
    });

    res.status(201).json({
      success: true,
      data: {
        orderId,
        userId,
        items,
        totalAmount,
        status: "created",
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
        message: "Failed to create order",
      },
    });
  }
});

// Get order by ID
app.get("/orders/:id", authorizeOrderAccess, async (req, res) => {
  try {
    const orderId = req.params.id;

    const result = await pool.query("SELECT * FROM orders WHERE id = $1", [
      orderId,
    ]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: {
          code: "ORDER_NOT_FOUND",
          message: "Order not found",
        },
      });
    }

    res.json({
      success: true,
      data: {
        ...result.rows[0],
        items: JSON.parse(result.rows[0].items),
      },
    });
  } catch (error) {
    logger.error(error);
    res.status(500).json({
      success: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Failed to fetch order",
      },
    });
  }
});

// List user's orders
app.get("/orders", async (req, res) => {
  try {
    const userId = req.headers["x-user-id"];
    const userRoles = req.headers["x-user-roles"]?.split(",") || [];
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const offset = (page - 1) * limit;
    const status = req.query.status;

    let query = "SELECT * FROM orders";
    let countQuery = "SELECT COUNT(*) FROM orders";
    let queryParams = [];
    let countParams = [];
    let paramCounter = 1;

    // Build WHERE clause
    const whereClauses = [];

    // Non-admins can only see their own orders
    if (!userRoles.includes("admin")) {
      whereClauses.push(`user_id = $${paramCounter}`);
      queryParams.push(userId);
      countParams.push(userId);
      paramCounter++;
    }

    // Filter by status
    if (status) {
      whereClauses.push(`status = $${paramCounter}`);
      queryParams.push(status);
      countParams.push(status);
      paramCounter++;
    }

    // Add WHERE clause if needed
    if (whereClauses.length > 0) {
      const whereClause = " WHERE " + whereClauses.join(" AND ");
      query += whereClause;
      countQuery += whereClause;
    }

    // Add ordering and pagination
    query += ` ORDER BY created_at DESC LIMIT $${paramCounter} OFFSET $${
      paramCounter + 1
    }`;
    queryParams.push(limit, offset);

    // Get total count
    const countResult = await pool.query(countQuery, countParams);
    const total = parseInt(countResult.rows[0].count);

    // Get orders
    const result = await pool.query(query, queryParams);

    // Parse JSON items
    const orders = result.rows.map((order) => ({
      ...order,
      items: JSON.parse(order.items),
    }));

    res.json({
      success: true,
      data: {
        orders,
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
        message: "Failed to fetch orders",
      },
    });
  }
});

// Update order status
app.patch("/orders/:id/status", authorizeOrderAccess, async (req, res) => {
  try {
    const validatedData = updateOrderSchema.parse(req.body);
    const orderId = req.params.id;

    const { status } = validatedData;

    if (!status) {
      return res.status(400).json({
        success: false,
        error: {
          code: "VALIDATION_ERROR",
          message: "Status is required",
        },
      });
    }

    const result = await pool.query(
      `UPDATE orders 
       SET status = $1, updated_at = CURRENT_TIMESTAMP 
       WHERE id = $2 
       RETURNING *`,
      [status, orderId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: {
          code: "ORDER_NOT_FOUND",
          message: "Order not found",
        },
      });
    }

    // Publish status updated event
    logger.info({
      event: "ORDER_STATUS_UPDATED",
      orderId,
      oldStatus: result.rows[0].status,
      newStatus: status,
      timestamp: new Date().toISOString(),
    });

    res.json({
      success: true,
      data: {
        ...result.rows[0],
        items: JSON.parse(result.rows[0].items),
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
        message: "Failed to update order",
      },
    });
  }
});

// Cancel order
app.post("/orders/:id/cancel", authorizeOrderAccess, async (req, res) => {
  try {
    const orderId = req.params.id;

    const result = await pool.query(
      `UPDATE orders 
       SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP 
       WHERE id = $1 AND status NOT IN ('completed', 'cancelled')
       RETURNING *`,
      [orderId]
    );

    if (result.rows.length === 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: "CANCEL_FAILED",
          message: "Cannot cancel order in current status",
        },
      });
    }

    // Publish cancellation event
    logger.info({
      event: "ORDER_CANCELLED",
      orderId,
      timestamp: new Date().toISOString(),
    });

    res.json({
      success: true,
      data: {
        ...result.rows[0],
        items: JSON.parse(result.rows[0].items),
      },
    });
  } catch (error) {
    logger.error(error);
    res.status(500).json({
      success: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Failed to cancel order",
      },
    });
  }
});

// Health check
app.get("/health", (req, res) => {
  res.json({ status: "OK", service: "orders" });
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
    logger.info(`Orders service running on port ${PORT}`);
  });
});
