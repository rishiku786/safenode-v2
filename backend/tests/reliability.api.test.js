// ============================================================
// SafeNode — Phase 3 Reliability, Idempotency & Replay Tests
// Uses isolated in-memory MongoDB, fake credentials,
// synthetic locations, mocked FCM, and Socket.IO loopback.
// ============================================================

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'safenode_test_secret_phase3';
process.env.ALERT_CANCEL_WINDOW_MS = '60000';
process.env.ALERT_RETRY_MAX = '3';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

const http = require('http');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { io: ioClient } = require('socket.io-client');

const createApp = require('../app');
const { Alert, SensorData } = require('../models');
const { initSocket, closeSocket } = require('../services/socket');
const { setNotificationHandler } = require('../services/notifications');
const { deliverAlertWithRetry } = require('../services/alertDelivery');

jest.setTimeout(120000);

function connectSocket(baseUrl, token) {
  return new Promise((resolve, reject) => {
    const client = ioClient(baseUrl, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    const timer = setTimeout(() => {
      client.close();
      reject(new Error('Socket timeout'));
    }, 5000);
    client.once('connect', () => {
      clearTimeout(timer);
      resolve(client);
    });
    client.once('connect_error', (err) => {
      clearTimeout(timer);
      client.close();
      reject(err);
    });
  });
}

describe('SafeNode Phase 3 Idempotency, Replay & Race Reliability', () => {
  let mongoServer;
  let app;
  let httpServer;
  let baseUrl;
  let notificationImpl;
  const sentNotifications = [];

  let a1Id;
  let u1Id;
  let a1Token;
  let u1Token;

  const gpsU1 = { lat: 28.6139, lng: 77.2090, accuracy: 5, altitude: 220 };

  async function startServerInstance() {
    app = createApp();
    httpServer = http.createServer(app);
    initSocket(httpServer);
    await new Promise((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
        resolve();
      });
    });
  }

  async function stopServerInstance() {
    await closeSocket();
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
      httpServer = null;
    }
  }

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri('safenode_test_phase3');
    if (!uri.startsWith('mongodb://127.0.0.1') && !uri.startsWith('mongodb://localhost')) {
      throw new Error(`Refusing non-local test DB URI: ${uri}`);
    }

    await mongoose.connect(uri);
    await startServerInstance();

    notificationImpl = async (fcmToken, alertData) => {
      sentNotifications.push({ fcmToken, alertData });
      return 'mock-fcm-id';
    };
    setNotificationHandler(async (fcmToken, alertData) => notificationImpl(fcmToken, alertData));

    a1Id = (await request(app).post('/api/auth/supervisor/register').send({
      name: 'Phase3 Admin',
      email: 'p3-a1@example.test',
      phone: '9300000001',
      password: 'password-a1',
      site: 'Mine-P3',
    })).body.id;

    u1Id = (await request(app).post('/api/auth/worker/register').send({
      name: 'Phase3 Worker',
      employeeId: 'P3-EMP-001',
      email: 'p3-u1@example.test',
      phone: '8300000001',
      password: 'password-u1',
      site: 'Mine-P3',
      supervisorId: a1Id,
    })).body.id;

    a1Token = (await request(app).post('/api/auth/supervisor/login').send({
      email: 'p3-a1@example.test',
      password: 'password-a1',
    })).body.token;

    u1Token = (await request(app).post('/api/auth/worker/login').send({
      email: 'p3-u1@example.test',
      password: 'password-u1',
    })).body.token;

    await request(app)
      .put('/api/supervisors/fcm-token')
      .set('Authorization', `Bearer ${a1Token}`)
      .send({ token: 'fake-p3-fcm-a1' });
  });

  afterAll(async () => {
    setNotificationHandler(null);
    await stopServerInstance();
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  beforeEach(() => {
    sentNotifications.length = 0;
    notificationImpl = async (fcmToken, alertData) => {
      sentNotifications.push({ fcmToken, alertData });
      return 'mock-fcm-id';
    };
  });

  test('Parallel duplicate requests with same eventId create 1 durable record & 1 notification', async () => {
    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/alerts/sos')
        .set('Authorization', `Bearer ${u1Token}`)
        .send({ gps: { lat: gpsU1.lat, lng: gpsU1.lng }, eventId: 'sos-parallel-001' }),
      request(app)
        .post('/api/alerts/sos')
        .set('Authorization', `Bearer ${u1Token}`)
        .send({ gps: { lat: gpsU1.lat, lng: gpsU1.lng }, eventId: 'sos-parallel-001' }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 201]);
    expect(r1.body._id).toBe(r2.body._id);
    expect([r1.body.duplicate, r2.body.duplicate]).toContain(true);
    expect(sentNotifications).toHaveLength(1);

    const matchingAlerts = await Alert.find({ workerId: u1Id, eventId: 'sos:sos-parallel-001' });
    expect(matchingAlerts).toHaveLength(1);
    expect(matchingAlerts[0].deliveryStatus).toBe('DELIVERED');
    expect(matchingAlerts[0].deliveryAttempts).toBe(1);
    expect(matchingAlerts[0].emittedAt).toBeInstanceOf(Date);

    // Parallel sensor data retries with same eventId
    const beforeCount = await SensorData.countDocuments({ workerId: u1Id });
    const [s1, s2] = await Promise.all([
      request(app)
        .post('/api/sensors/data')
        .set('Authorization', `Bearer ${u1Token}`)
        .send({
          accel: { x: 1.0, y: 9.8, z: 0.5 },
          gps: gpsU1,
          timestamp: '2026-02-01T10:00:00.000Z',
          eventId: 'sensor-parallel-001',
        }),
      request(app)
        .post('/api/sensors/data')
        .set('Authorization', `Bearer ${u1Token}`)
        .send({
          accel: { x: 1.0, y: 9.8, z: 0.5 },
          gps: gpsU1,
          timestamp: '2026-02-01T10:00:00.000Z',
          eventId: 'sensor-parallel-001',
        }),
    ]);
    expect(s1.status).toBe(200);
    expect(s2.status).toBe(200);
    expect([s1.body.duplicate, s2.body.duplicate]).toContain(true);
    const afterCount = await SensorData.countDocuments({ workerId: u1Id });
    expect(afterCount - beforeCount).toBe(1);
  });

  test('Two genuinely distinct events with identical readings/timestamps are NOT suppressed', async () => {
    const fixedTime = '2026-02-01T10:05:00.000Z';
    const beforeSensors = await SensorData.countDocuments({ workerId: u1Id });

    const sA = await request(app)
      .post('/api/sensors/data')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({
        accel: { x: 1.0, y: 9.8, z: 0.5 },
        gps: gpsU1,
        timestamp: fixedTime,
        eventId: 'sensor-distinct-A',
      });
    const sB = await request(app)
      .post('/api/sensors/data')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({
        accel: { x: 1.0, y: 9.8, z: 0.5 },
        gps: gpsU1,
        timestamp: fixedTime,
        eventId: 'sensor-distinct-B',
      });

    expect(sA.status).toBe(200);
    expect(sB.status).toBe(200);
    expect(sA.body.duplicate).toBeUndefined();
    expect(sB.body.duplicate).toBeUndefined();
    expect((await SensorData.countDocuments({ workerId: u1Id })) - beforeSensors).toBe(2);

    const sosA = await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ gps: { lat: gpsU1.lat, lng: gpsU1.lng }, eventId: 'sos-distinct-A' });
    const sosB = await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ gps: { lat: gpsU1.lat, lng: gpsU1.lng }, eventId: 'sos-distinct-B' });

    expect(sosA.status).toBe(201);
    expect(sosB.status).toBe(201);
    expect(sosA.body._id).not.toBe(sosB.body._id);
    expect(sentNotifications).toHaveLength(2);
  });

  test('Batch sync creates alerts with idempotency and skips duplicate eventIds', async () => {
    const t0 = new Date('2026-02-01T10:15:00.000Z').getTime();
    const batchRes = await request(app)
      .post('/api/sensors/batch')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({
        readings: [
          {
            accel: { x: 0.4, y: 1.0, z: 1.4 },
            gps: gpsU1,
            timestamp: new Date(t0).toISOString(),
            eventId: 'batch-fall-1',
          },
          {
            accel: { x: 16, y: 20, z: 5 },
            gps: gpsU1,
            timestamp: new Date(t0 + 250).toISOString(),
            eventId: 'batch-fall-2',
          },
          {
            accel: { x: 0.2, y: 0.2, z: 0.3 },
            gps: gpsU1,
            timestamp: new Date(t0 + 3500).toISOString(),
            eventId: 'batch-fall-3',
          },
          // Duplicate of batch-fall-3 in same batch
          {
            accel: { x: 0.2, y: 0.2, z: 0.3 },
            gps: gpsU1,
            timestamp: new Date(t0 + 3500).toISOString(),
            eventId: 'batch-fall-3',
          },
        ],
      });

    expect(batchRes.status).toBe(200);
    expect(batchRes.body).toEqual({ processed: 3, alertsTriggered: 1, duplicatesSkipped: 1 });
    expect(sentNotifications).toHaveLength(1);
    expect(sentNotifications[0].alertData.type).toBe('FALL_DETECTED');
  });

  test('Offline supervisor reconnects, reconciles cancelled & active alerts, and survives simulated restart', async () => {
    const syncStart = new Date().toISOString();

    // Supervisor is offline while U1 creates SOS #1, cancels it, and creates SOS #2
    const sos1 = await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ eventId: 'offline-sos-1' });
    expect(sos1.status).toBe(201);

    const cancel1 = await request(app)
      .patch(`/api/alerts/${sos1.body._id}/cancel`)
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ reason: 'False trigger while supervisor offline' });
    expect(cancel1.status).toBe(200);
    expect(cancel1.body.status).toBe('CANCELLED');
    expect(cancel1.body.version).toBe(2);

    const sos2 = await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ eventId: 'offline-sos-2' });
    expect(sos2.status).toBe(201);

    // Simulated process restart (HTTP + Socket.IO torn down and recreated against same DB)
    await stopServerInstance();
    await startServerInstance();

    // Duplicate retry after restart still deduplicates from durable receipt
    const retryAfterRestart = await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ eventId: 'offline-sos-2' });
    expect(retryAfterRestart.status).toBe(200);
    expect(retryAfterRestart.body.duplicate).toBe(true);
    expect(retryAfterRestart.body._id).toBe(sos2.body._id);

    // Supervisor reconnects via HTTP sync + Socket.IO alerts:sync
    const httpSync = await request(app)
      .get(`/api/alerts/sync?since=${encodeURIComponent(syncStart)}`)
      .set('Authorization', `Bearer ${a1Token}`);
    expect(httpSync.status).toBe(200);

    const syncedById = new Map(httpSync.body.alerts.map(a => [a._id, a]));
    expect(syncedById.get(sos1.body._id).status).toBe('CANCELLED');
    expect(syncedById.get(sos1.body._id).version).toBe(2);
    expect(syncedById.get(sos2.body._id).status).toBe('SENT');

    const sockA1 = await connectSocket(baseUrl, a1Token);
    try {
      const sockSync = await new Promise((resolve) => {
        sockA1.emit('alerts:sync', { since: syncStart }, resolve);
      });
      expect(sockSync.ok).toBe(true);
      const sockMap = new Map(sockSync.alerts.map(a => [a._id, a]));
      expect(sockMap.get(sos1.body._id).status).toBe('CANCELLED');
      expect(sockMap.get(sos2.body._id).status).toBe('SENT');

      // Mark SOS #2 viewed via socket and verify viewedAt + version increment
      const viewedAck = await new Promise((resolve) => {
        sockA1.emit('alert:viewed', { alertId: sos2.body._id }, resolve);
      });
      expect(viewedAck.ok).toBe(true);
      expect(viewedAck.viewedAt).toBeDefined();
      expect(viewedAck.version).toBe(2);
    } finally {
      sockA1.close();
    }
  });

  test('Concurrent cancel vs resolve race settles atomically with single winner and 409 loser', async () => {
    const sos = await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ eventId: 'race-sos-001' });
    expect(sos.status).toBe(201);
    const alertId = sos.body._id;

    const [cancelRes, resolveRes] = await Promise.all([
      request(app)
        .patch(`/api/alerts/${alertId}/cancel`)
        .set('Authorization', `Bearer ${u1Token}`)
        .send({ reason: 'User cancelled' }),
      request(app)
        .patch(`/api/alerts/${alertId}/resolve`)
        .set('Authorization', `Bearer ${a1Token}`)
        .send({ notes: 'Supervisor resolved' }),
    ]);

    const codes = [cancelRes.status, resolveRes.status].sort();
    expect(codes).toEqual([200, 409]);

    const finalAlert = await Alert.findById(alertId);
    expect(['CANCELLED', 'RESOLVED']).toContain(finalAlert.status);
    expect(finalAlert.version).toBe(2);
  });

  test('Bounded notification retries succeed after transient errors, fail cleanly when exhausted, and abort if cancelled', async () => {
    // 1. Transient failure twice, succeeds on 3rd attempt
    let callCount = 0;
    notificationImpl = async (fcmToken, alertData) => {
      callCount += 1;
      if (callCount < 3) {
        throw new Error(`Transient FCM error #${callCount}`);
      }
      sentNotifications.push({ fcmToken, alertData });
      return 'recovered-fcm-id';
    };

    const recoveredSos = await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ eventId: 'retry-recover-001' });
    expect(recoveredSos.status).toBe(201);
    expect(callCount).toBe(3);
    expect(sentNotifications).toHaveLength(1);
    expect(recoveredSos.body.deliveryStatus).toBe('DELIVERED');
    expect(recoveredSos.body.deliveryAttempts).toBe(3);

    // 2. Permanent failure exhausts bounded retries -> FAILED with lastDeliveryError
    notificationImpl = async () => {
      throw new Error('FCM permanent outage');
    };

    const failedSos = await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ eventId: 'retry-fail-001' });
    expect(failedSos.status).toBe(201);
    expect(failedSos.body.deliveryStatus).toBe('FAILED');
    expect(failedSos.body.deliveryAttempts).toBe(3);
    expect(failedSos.body.lastDeliveryError).toContain('FCM permanent outage');

    // 3. Mid-retry cancellation aborts remaining retries cleanly
    const cancelAlert = await Alert.create({
      workerId: u1Id,
      supervisorId: a1Id,
      type: 'MANUAL_SOS',
      status: 'SENT',
      version: 1,
      deliveryStatus: 'PENDING',
    });

    let abortCalls = 0;
    notificationImpl = async () => {
      abortCalls += 1;
      // Cancel alert right after first failed attempt
      await Alert.findByIdAndUpdate(cancelAlert._id, { status: 'CANCELLED', $inc: { version: 1 } });
      throw new Error('First attempt failed');
    };

    const abortOutcome = await deliverAlertWithRetry(cancelAlert._id, { maxAttempts: 3, retryBaseMs: 10 });
    expect(abortCalls).toBe(1);
    expect(abortOutcome.status).toBe('SKIPPED');
  });
});
