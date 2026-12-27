// ============================================================
// SafeNode Benchmark 4 — Idempotency & Duplicate Prevention
// Submits concurrent duplicate bursts with identical eventIds.
// ============================================================

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'safenode_bench_idemp_secret';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const createApp = require('../app');
const { Alert } = require('../models');
const { setNotificationHandler } = require('../services/notifications');

async function runIdempotencyBenchmark({ uniqueEvents = 25, duplicatesPerEvent = 4 } = {}) {
  const mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri('safenode_bench_idemp');
  await mongoose.connect(uri);

  let mockNotifications = 0;
  setNotificationHandler(async () => {
    mockNotifications += 1;
    return 'mock-fcm';
  });

  const app = createApp();

  try {
    const supId = (await request(app).post('/api/auth/supervisor/register').send({
      name: 'Idemp Sup',
      email: 'idemp-a1@example.test',
      phone: '9800000001',
      password: 'bench-password',
      site: 'Idemp-Site',
    })).body.id;

    const workerId = (await request(app).post('/api/auth/worker/register').send({
      name: 'Idemp Worker',
      employeeId: 'IDEMP-001',
      email: 'idemp-u1@example.test',
      phone: '8800000001',
      password: 'bench-password',
      site: 'Idemp-Site',
      supervisorId: supId,
    })).body.id;

    const supToken = (await request(app).post('/api/auth/supervisor/login').send({
      email: 'idemp-a1@example.test',
      password: 'bench-password',
    })).body.token;
    await request(app).put('/api/supervisors/fcm-token')
      .set('Authorization', `Bearer ${supToken}`)
      .send({ token: 'fake-idemp-fcm' });

    const workerToken = (await request(app).post('/api/auth/worker/login').send({
      email: 'idemp-u1@example.test',
      password: 'bench-password',
    })).body.token;

    // Warm-up event
    await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${workerToken}`)
      .send({ eventId: 'idemp-warmup', gps: { lat: 28.61, lng: 77.20 } });

    const beforeAlerts = await Alert.countDocuments({ workerId });
    mockNotifications = 0;

    let duplicatesHandled = 0;
    const t0 = process.hrtime.bigint();

    for (let i = 0; i < uniqueEvents; i += 1) {
      const eventId = `idemp-bench-${i}`;
      const batchPromises = Array.from({ length: duplicatesPerEvent }, () =>
        request(app)
          .post('/api/alerts/sos')
          .set('Authorization', `Bearer ${workerToken}`)
          .send({ eventId, gps: { lat: 28.6139, lng: 77.209 } })
      );
      const responses = await Promise.all(batchPromises);
      for (const r of responses) {
        if (r.status === 200 && r.body.duplicate === true) {
          duplicatesHandled += 1;
        }
      }
    }

    const durationMs = Number((Number(process.hrtime.bigint() - t0) / 1e6).toFixed(2));
    const afterAlerts = await Alert.countDocuments({ workerId });
    const persistedEvents = afterAlerts - beforeAlerts;

    return {
      totalAttemptedRequests: uniqueEvents * duplicatesPerEvent,
      uniqueLogicalEvents: uniqueEvents,
      actualPersistedEvents: persistedEvents,
      duplicatesHandled,
      duplicateAlertsCreated: persistedEvents - uniqueEvents,
      mockNotificationsSent: mockNotifications,
      processingDurationMs: durationMs,
    };
  } finally {
    setNotificationHandler(null);
    await mongoose.disconnect();
    await mongoServer.stop();
  }
}

if (require.main === module) {
  runIdempotencyBenchmark().then((res) => {
    console.log(JSON.stringify(res, null, 2));
  });
}

module.exports = { runIdempotencyBenchmark };
