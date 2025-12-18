const express = require("express");
const { createProxyMiddleware } = require("http-proxy-middleware");
const rateLimit = require("express-rate-limit");
const helmet = require("helmet");
const cors = require("cors");
const pino = require("pino");
const pinoHttp = require("pino-http");
const { v4: uuidv4 } = require("uuid");

const logger = pino({ level: process.env.LOG_LEVEL || "info" });
const httpLogger = pinoHttp({
  logger,
  genReqId: (req) => req.headers["x-request-id"] || uuidv4(),
});

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(httpLogger);
app.use(helmet());
app.use(cors());
app.use(express.json());

// Request ID middleware
app.use((req, res, next) => {
  req.id = req.headers["x-request-id"] || uuidv4();
  res.setHeader("X-Request-ID", req.id);
  next();
});

// Rate limiting - только для публичных маршрутов
const publicLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  skip: (req) => req.path.startsWith("/v1/orders"), // Не ограничиваем заказы
});

// Применяем лимитер ко всем маршрутам
app.use("/v1", publicLimiter);

// Создаем прокси без аутентификации для публичных маршрутов
const createPublicProxy = (target) => {
  return createProxyMiddleware({
    target,
    changeOrigin: true,
    pathRewrite: {
      "^/v1": "",
    },
    onProxyReq: (proxyReq, req) => {
      proxyReq.setHeader("X-Request-ID", req.id);
    },
    onError: (err, req, res) => {
      logger.error("Proxy error:", err);
      res.status(500).json({
        success: false,
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "Service temporarily unavailable",
        },
      });
    },
  });
};

// Создаем прокси с аутентификацией для защищенных маршрутов
const createAuthProxy = (target) => {
  return (req, res, next) => {
    // Проверяем токен
    const authHeader = req.headers["authorization"];
    const token = authHeader && authHeader.split(" ")[1];

    if (!token) {
      return res.status(401).json({
        success: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Access token required",
        },
      });
    }

    // Если токен есть, проксируем запрос
    const proxy = createProxyMiddleware({
      target,
      changeOrigin: true,
      pathRewrite: {
        "^/v1": "",
      },
      onProxyReq: (proxyReq, req) => {
        proxyReq.setHeader("X-Request-ID", req.id);
        // Передаем токен дальше
        if (authHeader) {
          proxyReq.setHeader("Authorization", authHeader);
        }
      },
    });

    proxy(req, res, next);
  };
};

// Маршруты

// Публичные маршруты Users Service
app.use(
  "/v1/users/register",
  createPublicProxy(process.env.USERS_SERVICE_URL || "http://localhost:3001")
);

app.use(
  "/v1/users/login",
  createPublicProxy(process.env.USERS_SERVICE_URL || "http://localhost:3001")
);

// Защищенные маршруты Users Service (требуют аутентификации)
app.use(
  "/v1/users/profile",
  createAuthProxy(process.env.USERS_SERVICE_URL || "http://localhost:3001")
);

app.use(
  "/v1/users",
  createAuthProxy(process.env.USERS_SERVICE_URL || "http://localhost:3001")
);

// Все маршруты Orders Service требуют аутентификации
app.use(
  "/v1/orders",
  createAuthProxy(process.env.ORDERS_SERVICE_URL || "http://localhost:3002")
);

// Health check (публичный)
app.get("/health", (req, res) => {
  res.json({
    status: "OK",
    service: "api-gateway",
    timestamp: new Date().toISOString(),
  });
});

// 404 handler
app.use("/v1/*", (req, res) => {
  res.status(404).json({
    success: false,
    error: {
      code: "NOT_FOUND",
      message: "Route not found",
    },
  });
});

// Error handling middleware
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

app.listen(PORT, () => {
  logger.info(`API Gateway running on port ${PORT}`);
  logger.info(`Public routes: /v1/users/register, /v1/users/login`);
  logger.info(`Protected routes require Authorization: Bearer <token>`);
});
