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

function getMetricsSnapshot() {
  return {
    counters: { ...counters },
    uptimeSec: Math.floor(process.uptime()),
  };
}

function resetMetrics() {
  for (const key of Object.keys(counters)) {
    counters[key] = 0;
  }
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
  getMetricsSnapshot,
  resetMetrics,
  logEvent,
  setLogSink,
};
