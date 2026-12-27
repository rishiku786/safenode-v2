// ============================================================
// SafeNode — Phase 4 Query Plan Benchmark, Pagination & Ops Tests
// Compares unindexed vs compound-indexed query on 5,000 synthetic
// alerts in isolated local MongoMemoryServer.
// ============================================================

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'safenode_test_secret_phase4';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const createApp = require('../app');
const { Alert, Supervisor, Worker } = require('../models');
const { setNotificationHandler } = require('../services/notifications');
const { resetMetrics, setLogSink, logEvent } = require('../services/metrics');

jest.setTimeout(120000);

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(3));
}

function getWinningStageName(plan) {
  if (!plan) return 'UNKNOWN';
  if (plan.stage === 'COLLSCAN' || plan.stage === 'IXSCAN') return plan.stage;
  if (plan.inputStage) return getWinningStageName(plan.inputStage);
  if (Array.isArray(plan.inputStages) && plan.inputStages.length > 0) {
    return getWinningStageName(plan.inputStages[0]);
  }
  return plan.stage || 'UNKNOWN';
}

async function runTimedQuery(fn, warmupRuns, sampleRuns) {
  for (let i = 0; i < warmupRuns; i += 1) {
    await fn();
  }
  const timingsMs = [];
  let errors = 0;
  for (let i = 0; i < sampleRuns; i += 1) {
    const t0 = process.hrtime.bigint();
    try {
      await fn();
    } catch {
      errors += 1;
    }
    const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
    timingsMs.push(elapsedMs);
  }
  const sorted = [...timingsMs].sort((a, b) => a - b);
  return {
    sampleSize: sampleRuns,
    warmupRuns,
    medianMs: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    errors,
  };
}

describe('SafeNode Phase 4 Query Performance, Pagination & Observability', () => {
  let mongoServer;
  let app;

  let a1Id;
  let u1Id;
  let a1Token;
  let u1Token;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri('safenode_test_phase4');
    if (!uri.startsWith('mongodb://127.0.0.1') && !uri.startsWith('mongodb://localhost')) {
      throw new Error(`Refusing non-local test DB URI: ${uri}`);
    }

    await mongoose.connect(uri);
    app = createApp();
    setNotificationHandler(async () => 'mock-fcm-id');

    a1Id = (await request(app).post('/api/auth/supervisor/register').send({
      name: 'Ops Admin',
      email: 'p4-a1@example.test',
      phone: '9400000001',
      password: 'password-a1',
      site: 'Mine-P4',
    })).body.id;

    u1Id = (await request(app).post('/api/auth/worker/register').send({
      name: 'Ops Worker',
      employeeId: 'P4-EMP-001',
      email: 'p4-u1@example.test',
      phone: '8400000001',
      password: 'password-u1',
      site: 'Mine-P4',
      supervisorId: a1Id,
    })).body.id;

    a1Token = (await request(app).post('/api/auth/supervisor/login').send({
      email: 'p4-a1@example.test',
      password: 'password-a1',
    })).body.token;

    u1Token = (await request(app).post('/api/auth/worker/login').send({
      email: 'p4-u1@example.test',
      password: 'password-u1',
    })).body.token;
  });

  afterAll(async () => {
    setNotificationHandler(null);
    setLogSink(null);
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  test('Compound index eliminates COLLSCAN and reduces examined docs on 5,000 synthetic alerts', async () => {
    // Seed 5,000 synthetic alerts across 10 supervisors (500 for a1Id)
    const otherSupervisors = Array.from({ length: 9 }, () => new mongoose.Types.ObjectId());
    const allSups = [new mongoose.Types.ObjectId(a1Id), ...otherSupervisors];
    const otherWorkers = Array.from({ length: 9 }, () => new mongoose.Types.ObjectId());
    const allWorkers = [new mongoose.Types.ObjectId(u1Id), ...otherWorkers];
    const statuses = ['SENT', 'ACKNOWLEDGED', 'RESOLVED', 'CANCELLED'];
    const baseTime = new Date('2026-03-01T00:00:00.000Z').getTime();

    const docs = [];
    for (let i = 0; i < 5000; i += 1) {
      const idx = i % 10;
      docs.push({
        workerId: allWorkers[idx],
        supervisorId: allSups[idx],
        type: 'MANUAL_SOS',
        status: statuses[i % statuses.length],
        version: 1,
        deliveryStatus: 'SKIPPED',
        timestamp: new Date(baseTime + i * 1000),
        updatedAt: new Date(baseTime + i * 1000),
      });
    }
    await Alert.insertMany(docs);

    const queryFilter = {
      supervisorId: new mongoose.Types.ObjectId(a1Id),
      status: { $in: ['SENT', 'ACKNOWLEDGED'] },
    };

    const runUnresolvedQuery = () =>
      Alert.find(queryFilter).sort({ timestamp: -1 }).limit(50).lean();

    // 1. Baseline without secondary indexes (force COLLSCAN on exact same dataset)
    await Alert.collection.dropIndexes();
    const unindexedExplain = await Alert.collection
      .find(queryFilter)
      .sort({ timestamp: -1 })
      .limit(50)
      .explain('executionStats');
    const unindexedStats = unindexedExplain.executionStats;
    const unindexedStage = getWinningStageName(unindexedExplain.queryPlanner.winningPlan);
    const unindexedBench = await runTimedQuery(runUnresolvedQuery, 5, 40);

    // 2. Sync schema compound indexes (IXSCAN)
    await Alert.syncIndexes();
    await Worker.syncIndexes();

    const indexedExplain = await Alert.collection
      .find(queryFilter)
      .sort({ timestamp: -1 })
      .limit(50)
      .explain('executionStats');
    const indexedStats = indexedExplain.executionStats;
    const indexedStage = getWinningStageName(indexedExplain.queryPlanner.winningPlan);
    const indexedBench = await runTimedQuery(runUnresolvedQuery, 5, 40);

    // Single-status query uses exact covered prefix { supervisorId, status, timestamp } -> 50 docs
    const singleStatusExplain = await Alert.collection
      .find({ supervisorId: new mongoose.Types.ObjectId(a1Id), status: 'SENT' })
      .sort({ timestamp: -1 })
      .limit(50)
      .explain('executionStats');

    console.log('PHASE4_BENCHMARK', JSON.stringify({
      datasetSize: 5000,
      unindexed: {
        stage: unindexedStage,
        totalDocsExamined: unindexedStats.totalDocsExamined,
        executionTimeMillis: unindexedStats.executionTimeMillis,
        ...unindexedBench,
      },
      indexed: {
        stage: indexedStage,
        totalDocsExamined: indexedStats.totalDocsExamined,
        totalKeysExamined: indexedStats.totalKeysExamined,
        singleStatusDocsExamined: singleStatusExplain.executionStats.totalDocsExamined,
        executionTimeMillis: indexedStats.executionTimeMillis,
        ...indexedBench,
      },
    }));

    expect(unindexedStage).toBe('COLLSCAN');
    expect(unindexedStats.totalDocsExamined).toBe(5000);
    expect(indexedStage).toBe('IXSCAN');
    // $in with 2 statuses scans at most 50 per branch = 100 docs (50x fewer than COLLSCAN)
    expect(indexedStats.totalDocsExamined).toBe(100);
    expect(singleStatusExplain.executionStats.totalDocsExamined).toBe(50);
    expect(unindexedBench.errors).toBe(0);
    expect(indexedBench.errors).toBe(0);
  });

  test('Bounded pagination preserves legacy array defaults while supporting page & status filters', async () => {
    // Legacy default returns an Array (backward compatible)
    const legacyAlerts = await request(app)
      .get('/api/alerts')
      .set('Authorization', `Bearer ${a1Token}`);
    expect(legacyAlerts.status).toBe(200);
    expect(Array.isArray(legacyAlerts.body)).toBe(true);
    expect(legacyAlerts.body.length).toBe(50);

    // Paginated + unresolved filter returns bounded envelope
    const page1 = await request(app)
      .get('/api/alerts?page=1&limit=20&status=unresolved')
      .set('Authorization', `Bearer ${a1Token}`);
    expect(page1.status).toBe(200);
    expect(page1.body.data).toHaveLength(20);
    expect(page1.body.data.every(a => a.status === 'SENT' || a.status === 'ACKNOWLEDGED')).toBe(true);
    expect(page1.body.pagination).toEqual({
      page: 1,
      limit: 20,
      total: 250,
      totalPages: 13,
      hasMore: true,
    });

    const badStatus = await request(app)
      .get('/api/alerts?status=INVALID_STATUS')
      .set('Authorization', `Bearer ${a1Token}`);
    expect(badStatus.status).toBe(400);

    // Sensor history pagination
    for (let i = 0; i < 6; i += 1) {
      await request(app)
        .post('/api/sensors/data')
        .set('Authorization', `Bearer ${u1Token}`)
        .send({
          accel: { x: 1.0, y: 9.8, z: 0.2 },
          timestamp: new Date(Date.UTC(2026, 2, 2, 10, 0, i)).toISOString(),
        });
    }

    const legacyHistory = await request(app)
      .get(`/api/sensors/history/${u1Id}?limit=4`)
      .set('Authorization', `Bearer ${a1Token}`);
    expect(legacyHistory.status).toBe(200);
    expect(Array.isArray(legacyHistory.body)).toBe(true);
    expect(legacyHistory.body).toHaveLength(4);

    const pagedHistory = await request(app)
      .get(`/api/sensors/history/${u1Id}?page=2&limit=4`)
      .set('Authorization', `Bearer ${a1Token}`);
    expect(pagedHistory.status).toBe(200);
    expect(pagedHistory.body.data).toHaveLength(2);
    expect(pagedHistory.body.pagination).toEqual({
      page: 2,
      limit: 4,
      total: 6,
      totalPages: 2,
      hasMore: false,
    });
  });

  test('Readiness check, X-Request-Id, non-PII metrics, and safe structured logs work without PII', async () => {
    resetMetrics();
    const capturedLogs = [];
    setLogSink((entry) => capturedLogs.push(entry));

    const readyRes = await request(app)
      .get('/ready')
      .set('X-Request-Id', 'req-phase4-check-01');
    expect(readyRes.status).toBe(200);
    expect(readyRes.headers['x-request-id']).toBe('req-phase4-check-01');
    expect(readyRes.body.status).toBe('READY');
    expect(readyRes.body.db).toBe('connected');

    // Trigger accepted + duplicate + metrics check
    await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ gps: { lat: 28.6139, lng: 77.2090 }, eventId: 'p4-metric-sos-1' });
    await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ gps: { lat: 28.6139, lng: 77.2090 }, eventId: 'p4-metric-sos-1' });

    const metricsRes = await request(app).get('/metrics');
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.body.counters.accepted).toBeGreaterThanOrEqual(1);
    expect(metricsRes.body.counters.duplicate).toBeGreaterThanOrEqual(1);

    // Ensure no PII or coordinates exist anywhere in metrics or structured logs
    const metricsJson = JSON.stringify(metricsRes.body);
    expect(metricsJson).not.toContain(u1Id);
    expect(metricsJson).not.toContain(a1Id);
    expect(metricsJson).not.toContain('28.6139');
    expect(metricsJson).not.toContain('77.209');

    const sanitizedEntry = logEvent('info', 'test_scrub', {
      requestId: 'req-123',
      token: 'secret-jwt',
      gps: { lat: 28.6, lng: 77.2 },
      workerId: u1Id,
      email: 'p4-u1@example.test',
      status: 200,
    });
    expect(sanitizedEntry.token).toBeUndefined();
    expect(sanitizedEntry.gps).toBeUndefined();
    expect(sanitizedEntry.workerId).toBeUndefined();
    expect(sanitizedEntry.email).toBeUndefined();
    expect(sanitizedEntry.status).toBe(200);
    expect(capturedLogs.some(l => l.requestId === 'req-phase4-check-01')).toBe(true);
  });
});
