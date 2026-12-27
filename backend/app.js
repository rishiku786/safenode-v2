// ============================================================
// SafeNode Backend — Express Application Setup
// ============================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const yaml = require('js-yaml');
const swaggerUi = require('swagger-ui-express');

const authRoutes       = require('./routes/auth');
const workerRoutes     = require('./routes/workers');
const sensorRoutes     = require('./routes/sensors');
const alertRoutes      = require('./routes/alerts');
const supervisorRoutes = require('./routes/supervisors');
const {
  getMetricsSnapshot,
  incrementCounter,
  recordHttpRequest,
  setGauge,
  logEvent,
} = require('./services/metrics');

function sanitizeRequestId(raw) {
  if (typeof raw === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(raw.trim())) {
    return raw.trim();
  }
  return crypto.randomUUID();
}

function loadOpenApiSpec() {
  const candidates = [
    path.resolve(__dirname, '../docs/openapi.yaml'),
    path.resolve(__dirname, './openapi.yaml'),
  ];
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      return yaml.load(fs.readFileSync(filePath, 'utf8'));
    }
  }
  return null;
}

/**
 * Create and configure the Express app without starting DB or HTTP server.
 * @returns {import('express').Express}
 */
function createApp() {
  const app = express();

  // ── Request ID & Safe Structured Request Logging ────────────
  app.use((req, res, next) => {
    const startNs = process.hrtime.bigint();
    const requestId = sanitizeRequestId(req.headers['x-request-id']);
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      const roundedMs = Number(durationMs.toFixed(2));
      recordHttpRequest(res.statusCode, roundedMs);

      const routePath = req.baseUrl ? `${req.baseUrl}${req.route ? req.route.path : ''}` : req.path;
      logEvent(res.statusCode >= 500 ? 'error' : 'info', 'http_request', {
        requestId,
        method: req.method,
        path: routePath,
        status: res.statusCode,
        durationMs: roundedMs,
      });
    });

    next();
  });

  // ── Middleware ──────────────────────────────────────────────
  app.use(helmet());
  app.use(cors());
  app.use(express.json());

  // ── Routes ──────────────────────────────────────────────────
  app.use('/api/auth',        authRoutes);
  app.use('/api/workers',     workerRoutes);
  app.use('/api/sensors',     sensorRoutes);
  app.use('/api/alerts',      alertRoutes);
  app.use('/api/supervisors', supervisorRoutes);

  // ── Local OpenAPI / Swagger UI ──────────────────────────────
  const openApiSpec = loadOpenApiSpec();
  if (openApiSpec && process.env.ENABLE_SWAGGER !== 'false') {
    app.get('/api-docs.json', (req, res) => res.json(openApiSpec));
    app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));
  }

  // ── Isolated Non-Production Demo UI ─────────────────────────
  if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_DEMO === 'true') {
    const publicDir = path.resolve(__dirname, './public');
    if (fs.existsSync(publicDir)) {
      app.use('/demo-assets', express.static(publicDir));
      app.get('/demo', (req, res) => res.sendFile(path.join(publicDir, 'demo.html')));
    }
  }

  // ── Health, Readiness & Non-PII Metrics ─────────────────────
  app.get('/health', (req, res) => res.json({ status: 'OK', time: new Date() }));

  app.get('/ready', async (req, res) => {
    try {
      if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
        setGauge('dbPingDurationMs', null);
        return res.status(503).json({ status: 'NOT_READY', db: 'disconnected' });
      }
      const pingStart = process.hrtime.bigint();
      await mongoose.connection.db.admin().ping();
      const pingMs = Number((Number(process.hrtime.bigint() - pingStart) / 1e6).toFixed(2));
      setGauge('dbPingDurationMs', pingMs);

      return res.json({
        status: 'READY',
        db: 'connected',
        dbPingDurationMs: pingMs,
        uptimeSec: Math.floor(process.uptime()),
      });
    } catch {
      setGauge('dbPingDurationMs', null);
      return res.status(503).json({ status: 'NOT_READY', db: 'error' });
    }
  });

  app.get('/metrics', (req, res) => res.json(getMetricsSnapshot()));

  // ── Safe Error Handler (invalid JSON, unexpected errors) ────
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON payload' });
    }
    incrementCounter('failed');
    logEvent('error', 'unhandled_error', { requestId: req.requestId });
    if (res.headersSent) return next(err);
    return res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

module.exports = createApp;
module.exports.createApp = createApp;
module.exports.loadOpenApiSpec = loadOpenApiSpec;
