// ============================================================
// SafeNode — Extended Operations, Recovery, OpenAPI & Edge Tests
// ============================================================

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'safenode_test_secret_unit_ops';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

const http = require('http');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const createApp = require('../app');
const { loadOpenApiSpec } = require('../app');
const { gracefulShutdown } = require('../server');
const { Alert, Worker } = require('../models');
const { initSocket, closeSocket } = require('../services/socket');
const { setNotificationHandler } = require('../services/notifications');
const { recoverPendingAlertDeliveries } = require('../services/alertDelivery');
const { resetMetrics } = require('../services/metrics');

jest.setTimeout(120000);

describe('SafeNode Operations, Recovery, OpenAPI & Edge Cases', () => {
  let mongoServer;
  let app;
  let a1Id;
  let u1Id;
  let a1Token;
  let u1Token;
  const sentNotifications = [];

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri('safenode_test_unit_ops');
    await mongoose.connect(uri);
    app = createApp();

    setNotificationHandler(async (fcmToken, alertData) => {
      sentNotifications.push({ fcmToken, alertData });
      return 'mock-fcm-id';
    });

    a1Id = (await request(app).post('/api/auth/supervisor/register').send({
      name: 'Ops Sup',
      email: 'ops-a1@example.test',
      phone: '9500000001',
      password: 'password-a1',
      site: 'Mine-Ops',
    })).body.id;

    u1Id = (await request(app).post('/api/auth/worker/register').send({
      name: 'Ops Worker',
      employeeId: 'OPS-EMP-001',
      email: 'ops-u1@example.test',
      phone: '8500000001',
      password: 'password-u1',
      site: 'Mine-Ops',
      supervisorId: a1Id,
    })).body.id;

    a1Token = (await request(app).post('/api/auth/supervisor/login').send({
      email: 'ops-a1@example.test',
      password: 'password-a1',
    })).body.token;

    u1Token = (await request(app).post('/api/auth/worker/login').send({
      email: 'ops-u1@example.test',
      password: 'password-u1',
    })).body.token;

    await request(app)
      .put('/api/supervisors/fcm-token')
      .set('Authorization', `Bearer ${a1Token}`)
      .send({ token: 'fake-ops-fcm-a1' });
  });

  afterAll(async () => {
    setNotificationHandler(null);
    await closeSocket();
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  beforeEach(() => {
    sentNotifications.length = 0;
  });

  test('Swagger UI, OpenAPI JSON, and spec consistency with mounted routes', async () => {
    const spec = loadOpenApiSpec();
    expect(spec).not.toBeNull();
    expect(spec.openapi).toBe('3.0.3');

    const expectedPaths = [
      '/health',
      '/ready',
      '/metrics',
      '/api-docs',
      '/api-docs.json',
      '/api/auth/supervisor/register',
      '/api/auth/supervisor/login',
      '/api/auth/worker/register',
      '/api/auth/worker/login',
      '/api/workers',
      '/api/workers/me',
      '/api/workers/fcm-token',
      '/api/workers/link-request',
      '/api/supervisors/me',
      '/api/supervisors/fcm-token',
      '/api/supervisors/workers/{workerId}/approve-link',
      '/api/supervisors/workers/{workerId}',
      '/api/sensors/data',
      '/api/sensors/batch',
      '/api/sensors/history/{workerId}',
      '/api/alerts',
      '/api/alerts/sync',
      '/api/alerts/sos',
      '/api/alerts/{id}/acknowledge',
      '/api/alerts/{id}/view',
      '/api/alerts/{id}/resolve',
      '/api/alerts/{id}/cancel',
    ];
    for (const p of expectedPaths) {
      expect(spec.paths[p]).toBeDefined();
    }

    const jsonRes = await request(app).get('/api-docs.json');
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.body.info.title).toContain('SafeNode');

    const uiRes = await request(app).get('/api-docs/');
    expect(uiRes.status).toBe(200);
    expect(uiRes.text).toContain('swagger');
  });

  test('Handles malformed JSON, duplicate registration, invalid sync params, view, and unlink', async () => {
    const badJson = await request(app)
      .post('/api/auth/worker/login')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(badJson.status).toBe(400);
    expect(badJson.body.error).toBe('Invalid JSON payload');

    const dupWorker = await request(app).post('/api/auth/worker/register').send({
      name: 'Dup',
      employeeId: 'OPS-EMP-001',
      email: 'ops-u1@example.test',
      phone: '8500000009',
      password: 'pw',
      site: 'Mine-Ops',
    });
    expect(dupWorker.status).toBe(409);

    const dupSup = await request(app).post('/api/auth/supervisor/register').send({
      name: 'Dup Sup',
      email: 'ops-a1@example.test',
      phone: '9500000009',
      password: 'pw',
      site: 'Mine-Ops',
    });
    expect(dupSup.status).toBe(409);

    const badSyncSince = await request(app)
      .get('/api/alerts/sync?since=invalid-date')
      .set('Authorization', `Bearer ${a1Token}`);
    expect(badSyncSince.status).toBe(400);

    const badSyncId = await request(app)
      .get('/api/alerts/sync?afterId=bad-id')
      .set('Authorization', `Bearer ${a1Token}`);
    expect(badSyncId.status).toBe(400);

    // Create SOS -> mark viewed -> verify viewedAt & metrics
    resetMetrics();
    const sos = await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ eventId: 'ops-sos-view-1' });
    expect(sos.status).toBe(201);

    const viewed = await request(app)
      .patch(`/api/alerts/${sos.body._id}/view`)
      .set('Authorization', `Bearer ${a1Token}`);
    expect(viewed.status).toBe(200);
    expect(viewed.body.viewedAt).toBeDefined();

    const metrics = await request(app).get('/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.body.counters.alertsCreated).toBeGreaterThanOrEqual(1);
    expect(metrics.body.counters.notificationAttempts).toBeGreaterThanOrEqual(1);
    expect(metrics.body.http.avgDurationMs).toBeGreaterThanOrEqual(0);

    // Unlink worker and verify supervisor loses access
    const unlink = await request(app)
      .delete(`/api/supervisors/workers/${u1Id}`)
      .set('Authorization', `Bearer ${a1Token}`);
    expect(unlink.status).toBe(200);
    expect(unlink.body.unlinked).toBe(true);

    const w = await Worker.findById(u1Id);
    expect(w.linkStatus).toBe('UNLINKED');
    expect(w.supervisorId).toBeUndefined();

    // Re-link for recovery test
    await Worker.findByIdAndUpdate(u1Id, { supervisorId: a1Id, linkStatus: 'LINKED' });
  });

  test('recoverPendingAlertDeliveries delivers pending SENT alerts and skips CANCELLED ones', async () => {
    const pendingSent = await Alert.create({
      workerId: u1Id,
      supervisorId: a1Id,
      type: 'MANUAL_SOS',
      status: 'SENT',
      deliveryStatus: 'PENDING',
      deliveryAttempts: 0,
      timestamp: new Date(),
      updatedAt: new Date(),
    });

    const pendingCancelled = await Alert.create({
      workerId: u1Id,
      supervisorId: a1Id,
      type: 'MANUAL_SOS',
      status: 'CANCELLED',
      deliveryStatus: 'PENDING',
      deliveryAttempts: 0,
      timestamp: new Date(),
      updatedAt: new Date(),
    });

    const results = await recoverPendingAlertDeliveries({ maxAttempts: 2, retryBaseMs: 5 });
    expect(results.some(r => r.status === 'DELIVERED')).toBe(true);
    expect(sentNotifications).toHaveLength(1);
    expect(String(sentNotifications[0].alertData.alertId)).toBe(String(pendingSent._id));

    const refreshedSent = await Alert.findById(pendingSent._id);
    const refreshedCancelled = await Alert.findById(pendingCancelled._id);
    expect(refreshedSent.deliveryStatus).toBe('DELIVERED');
    expect(refreshedCancelled.deliveryStatus).toBe('PENDING');
  });

  test('gracefulShutdown closes Socket.IO, HTTP server, and MongoDB without throwing', async () => {
    const tempServer = http.createServer(app);
    initSocket(tempServer);
    await new Promise((resolve) => tempServer.listen(0, '127.0.0.1', resolve));

    await gracefulShutdown({ server: tempServer, signal: 'SIGTERM', exitProcess: false });
    expect(tempServer.listening).toBe(false);
    expect(mongoose.connection.readyState).toBe(0);
  });
});
