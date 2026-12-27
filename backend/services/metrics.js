// ============================================================
// SafeNode — Non-PII Operational Counters & Structured Logger
// Never stores or logs user IDs, tokens, or GPS coordinates.
// ============================================================

const FORBIDDEN_LOG_KEYS = new Set([
  'token',
  'authorization',
  'password',
  'gps',
  'lat',
  'lng',
  'workerId',
  'supervisorId',
  'email',
  'phone',
  'accel',
  'gyro',
  'fcmToken',
  'notes',
  'reason',
  'cancelReason',
]);

const counters = {
  accepted: 0,
  duplicate: 0,
  retried: 0,
  recovered: 0,
  failed: 0,
  httpRequestsTotal: 0,
  httpRequestsFailed: 0,
  sensorReadingsProcessed: 0,
  alertsCreated: 0,
  notificationAttempts: 0,
  notificationFailures: 0,
};

const gauges = {
  activeSocketConnections: 0,
  dbPingDurationMs: null,
};

const timings = {
  httpDurationTotalMs: 0,
  httpDurationMaxMs: 0,
};

let logSink = (entry) => {
  if (process.env.NODE_ENV !== 'test' || process.env.LOG_IN_TESTS === 'true') {
    console.log(JSON.stringify(entry));
  }
};

function incrementCounter(name, amount = 1) {
  if (Object.prototype.hasOwnProperty.call(counters, name) && Number.isFinite(amount)) {
    counters[name] += amount;
  }
}

function setGauge(name, value) {
  if (Object.prototype.hasOwnProperty.call(gauges, name)) {
    gauges[name] = value;
  }
}

function recordHttpRequest(statusCode, durationMs) {
  counters.httpRequestsTotal += 1;
  if (statusCode >= 500) {
    counters.httpRequestsFailed += 1;
  }
  if (Number.isFinite(durationMs) && durationMs >= 0) {
    timings.httpDurationTotalMs += durationMs;
    if (durationMs > timings.httpDurationMaxMs) {
      timings.httpDurationMaxMs = durationMs;
    }
  }
}

function getMetricsSnapshot() {
  const reqCount = counters.httpRequestsTotal;
  const avgDurationMs = reqCount > 0
    ? Number((timings.httpDurationTotalMs / reqCount).toFixed(2))
    : 0;
  const failureRate = reqCount > 0
    ? Number((counters.httpRequestsFailed / reqCount).toFixed(4))
    : 0;

  return {
    counters: { ...counters },
    gauges: { ...gauges },
    http: {
      avgDurationMs,
      maxDurationMs: Number(timings.httpDurationMaxMs.toFixed(2)),
      failureRate,
    },
    uptimeSec: Math.floor(process.uptime()),
  };
}

function resetMetrics() {
  for (const key of Object.keys(counters)) {
    counters[key] = 0;
  }
  gauges.activeSocketConnections = 0;
  gauges.dbPingDurationMs = null;
  timings.httpDurationTotalMs = 0;
  timings.httpDurationMaxMs = 0;
}

function sanitizeFields(fields = {}) {
  const safe = {};
  for (const [key, value] of Object.entries(fields)) {
    if (FORBIDDEN_LOG_KEYS.has(key)) continue;
    if (value !== undefined && typeof value !== 'object') {
      safe[key] = value;
    }
  }
  return safe;
}

function setLogSink(fn) {
  logSink = typeof fn === 'function'
    ? fn
    : (entry) => {
        if (process.env.NODE_ENV !== 'test' || process.env.LOG_IN_TESTS === 'true') {
          console.log(JSON.stringify(entry));
        }
      };
}

function logEvent(level, event, fields = {}) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...sanitizeFields(fields),
  };
  logSink(entry);
  return entry;
}

module.exports = {
  incrementCounter,
  setGauge,
  recordHttpRequest,
  getMetricsSnapshot,
  resetMetrics,
  logEvent,
  setLogSink,
};
