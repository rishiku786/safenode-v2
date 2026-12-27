// ============================================================
// SafeNode Backend — Express Application Setup
// ============================================================

const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');

const authRoutes       = require('./routes/auth');
const workerRoutes     = require('./routes/workers');
const sensorRoutes     = require('./routes/sensors');
const alertRoutes      = require('./routes/alerts');
const supervisorRoutes = require('./routes/supervisors');
const { getMetricsSnapshot, incrementCounter, logEvent } = require('./services/metrics');

function sanitizeRequestId(raw) {
  if (typeof raw === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(raw.trim())) {
    return raw.trim();
  }
  return crypto.randomUUID();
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
      const routePath = req.baseUrl ? `${req.baseUrl}${req.route ? req.route.path : ''}` : req.path;
      logEvent(res.statusCode >= 500 ? 'error' : 'info', 'http_request', {
        requestId,
        method: req.method,
        path: routePath,
        status: res.statusCode,
        durationMs: Number(durationMs.toFixed(2)),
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

  // ── Health, Readiness & Non-PII Metrics ─────────────────────
  app.get('/health', (req, res) => res.json({ status: 'OK', time: new Date() }));

  app.get('/ready', async (req, res) => {
    try {
      if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
        return res.status(503).json({ status: 'NOT_READY', db: 'disconnected' });
      }
      await mongoose.connection.db.admin().ping();
      return res.json({
        status: 'READY',
        db: 'connected',
        uptimeSec: Math.floor(process.uptime()),
      });
    } catch {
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
