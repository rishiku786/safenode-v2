// ============================================================
// SafeNode — Phase 1 Baseline API & Persistence Tests
// Uses isolated in-memory MongoDB, fake credentials,
// synthetic locations, controlled clock, and mocked FCM.
// ============================================================

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'safenode_test_secret_not_for_production';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const createApp = require('../app');
const { Worker, Supervisor, SensorData, Alert } = require('../models');
const { setNotificationHandler } = require('../services/notifications');

jest.setTimeout(120000);

describe('SafeNode Phase 1 Baseline Contract', () => {
  let mongoServer;
  let app;
  const sentNotifications = [];

  // Synthetic fixtures
  const syntheticGpsU1 = { lat: 28.6139, lng: 77.2090, accuracy: 5, altitude: 220 };
  const syntheticGpsU2 = { lat: 19.0760, lng: 72.8777, accuracy: 6, altitude: 14 };
  const syntheticGpsU3 = { lat: 12.9716, lng: 77.5946, accuracy: 8, altitude: 920 };

  let a1Id;
  let a2Id;
  let u1Id;
  let u2Id;
  let u3Id;

  let a1Token;
  let a2Token;
  let u1Token;
  let u2Token;
  let u3Token;

  let fallAlertId;
  let sosAlertId;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri('safenode_test_baseline');

    // Fail closed if URI is not local loopback
    if (!uri.startsWith('mongodb://127.0.0.1') && !uri.startsWith('mongodb://localhost')) {
      throw new Error(`Refusing non-local test DB URI: ${uri}`);
    }

    await mongoose.connect(uri);
    app = createApp();

    setNotificationHandler(async (fcmToken, alertData) => {
      sentNotifications.push({ fcmToken, alertData });
      return 'mock-fcm-message-id';
    });
  });

  afterAll(async () => {
    jest.useRealTimers();
    setNotificationHandler(null);
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  beforeEach(() => {
    sentNotifications.length = 0;
  });

  test('GET /health returns OK', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('OK');
    expect(res.body.time).toBeDefined();
  });

  test('Registration and login create hashed accounts and JWTs for A1, A2, U1, U2, and unlinked U3', async () => {
    // Register supervisors A1 and A2
    const regA1 = await request(app).post('/api/auth/supervisor/register').send({
      name: 'Admin One',
      email: 'a1@example.test',
      phone: '9000000001',
      password: 'test-password-a1',
      site: 'Mine Block-1',
    });
    expect(regA1.status).toBe(201);
    expect(regA1.body.id).toBeDefined();
    expect(regA1.body.name).toBe('Admin One');
    a1Id = regA1.body.id;

    const regA2 = await request(app).post('/api/auth/supervisor/register').send({
      name: 'Admin Two',
      email: 'a2@example.test',
      phone: '9000000002',
      password: 'test-password-a2',
      site: 'Mine Block-2',
    });
    expect(regA2.status).toBe(201);
    a2Id = regA2.body.id;

    // Register U1 -> A1, U2 -> A2, U3 -> unlinked
    const regU1 = await request(app).post('/api/auth/worker/register').send({
      name: 'User One',
      employeeId: 'EMP-TEST-001',
      email: 'u1@example.test',
      phone: '8000000001',
      password: 'test-password-u1',
      site: 'Mine Block-1',
      supervisorId: a1Id,
    });
    expect(regU1.status).toBe(201);
    u1Id = regU1.body.id;

    const regU2 = await request(app).post('/api/auth/worker/register').send({
      name: 'User Two',
      employeeId: 'EMP-TEST-002',
      email: 'u2@example.test',
      phone: '8000000002',
      password: 'test-password-u2',
      site: 'Mine Block-2',
      supervisorId: a2Id,
    });
    expect(regU2.status).toBe(201);
    u2Id = regU2.body.id;

    const regU3 = await request(app).post('/api/auth/worker/register').send({
      name: 'Unlinked User',
      employeeId: 'EMP-TEST-003',
      email: 'u3@example.test',
      phone: '8000000003',
      password: 'test-password-u3',
      site: 'Mine Block-3',
    });
    expect(regU3.status).toBe(201);
    u3Id = regU3.body.id;

    // Verify stored DB records
    const dbA1 = await Supervisor.findById(a1Id);
    const dbU1 = await Worker.findById(u1Id);
    const dbU3 = await Worker.findById(u3Id);
    expect(dbA1.password).not.toBe('test-password-a1');
    expect(dbU1.password).not.toBe('test-password-u1');
    expect(String(dbU1.supervisorId)).toBe(a1Id);
    expect(dbU3.supervisorId).toBeUndefined();

    // Login all accounts
    const loginA1 = await request(app).post('/api/auth/supervisor/login').send({
      email: 'a1@example.test',
      password: 'test-password-a1',
    });
    expect(loginA1.status).toBe(200);
    expect(loginA1.body.token).toBeDefined();
    expect(loginA1.body.supervisor).toEqual({
      id: a1Id,
      name: 'Admin One',
      site: 'Mine Block-1',
    });
    a1Token = loginA1.body.token;

    const loginA2 = await request(app).post('/api/auth/supervisor/login').send({
      email: 'a2@example.test',
      password: 'test-password-a2',
    });
    expect(loginA2.status).toBe(200);
    a2Token = loginA2.body.token;

    const loginU1 = await request(app).post('/api/auth/worker/login').send({
      email: 'u1@example.test',
      password: 'test-password-u1',
    });
    expect(loginU1.status).toBe(200);
    expect(loginU1.body.token).toBeDefined();
    expect(loginU1.body.worker).toEqual({
      id: u1Id,
      name: 'User One',
      site: 'Mine Block-1',
    });
    u1Token = loginU1.body.token;

    const loginU2 = await request(app).post('/api/auth/worker/login').send({
      email: 'u2@example.test',
      password: 'test-password-u2',
    });
    expect(loginU2.status).toBe(200);
    u2Token = loginU2.body.token;

    const loginU3 = await request(app).post('/api/auth/worker/login').send({
      email: 'u3@example.test',
      password: 'test-password-u3',
    });
    expect(loginU3.status).toBe(200);
    u3Token = loginU3.body.token;

    // Bad password rejected
    const badLogin = await request(app).post('/api/auth/worker/login').send({
      email: 'u1@example.test',
      password: 'wrong-password',
    });
    expect(badLogin.status).toBe(401);
    expect(badLogin.body.error).toBe('Invalid credentials');

    // Register synthetic FCM tokens
    const fcmA1 = await request(app)
      .put('/api/supervisors/fcm-token')
      .set('Authorization', `Bearer ${a1Token}`)
      .send({ token: 'fake-fcm-token-a1' });
    expect(fcmA1.status).toBe(200);
    expect(fcmA1.body).toEqual({ updated: true });

    const fcmA2 = await request(app)
      .put('/api/supervisors/fcm-token')
      .set('Authorization', `Bearer ${a2Token}`)
      .send({ token: 'fake-fcm-token-a2' });
    expect(fcmA2.status).toBe(200);

    const fcmU1 = await request(app)
      .put('/api/workers/fcm-token')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ token: 'fake-fcm-token-u1' });
    expect(fcmU1.status).toBe(200);
  });

  test('Linking & profile endpoints reflect assigned supervisor and role behavior', async () => {
    const meU1 = await request(app)
      .get('/api/workers/me')
      .set('Authorization', `Bearer ${u1Token}`);
    expect(meU1.status).toBe(200);
    expect(meU1.body.password).toBeUndefined();
    expect(meU1.body.supervisorId.email).toBe('a1@example.test');

    const meU3 = await request(app)
      .get('/api/workers/me')
      .set('Authorization', `Bearer ${u3Token}`);
    expect(meU3.status).toBe(200);
    expect(meU3.body.supervisorId).toBeUndefined();

    const a1Workers = await request(app)
      .get('/api/workers')
      .set('Authorization', `Bearer ${a1Token}`);
    expect(a1Workers.status).toBe(200);
    expect(a1Workers.body.map(w => w.email)).toEqual(['u1@example.test']);

    const a2Workers = await request(app)
      .get('/api/workers')
      .set('Authorization', `Bearer ${a2Token}`);
    expect(a2Workers.status).toBe(200);
    expect(a2Workers.body.map(w => w.email)).toEqual(['u2@example.test']);

    const workerListDenied = await request(app)
      .get('/api/workers')
      .set('Authorization', `Bearer ${u1Token}`);
    expect(workerListDenied.status).toBe(403);

    const supMe = await request(app)
      .get('/api/supervisors/me')
      .set('Authorization', `Bearer ${a1Token}`);
    expect(supMe.status).toBe(200);
    expect(supMe.body.email).toBe('a1@example.test');
    expect(supMe.body.password).toBeUndefined();
  });

  test('Normal sensor reading & batch upload store SensorData without triggering alerts', async () => {
    const missingAccel = await request(app)
      .post('/api/sensors/data')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ gyro: { x: 0, y: 0, z: 0 } });
    expect(missingAccel.status).toBe(400);
    expect(missingAccel.body.error).toBe('Missing accelerometer data');

    const normalRes = await request(app)
      .post('/api/sensors/data')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({
        accel: { x: 1.2, y: 9.5, z: 1.8 },
        gyro: { x: 0.1, y: 0.1, z: 0.05 },
        gps: syntheticGpsU1,
        timestamp: '2026-01-01T10:00:00.000Z',
      });

    expect(normalRes.status).toBe(200);
    expect(normalRes.body.saved).toBe(true);
    expect(normalRes.body.alertTriggered).toBe(false);
    expect(normalRes.body.detection.isFall).toBe(false);
    expect(normalRes.body.detection.isInactive).toBe(false);

    const batchRes = await request(app)
      .post('/api/sensors/batch')
      .set('Authorization', `Bearer ${u2Token}`)
      .send({
        readings: [
          {
            accel: { x: 0.5, y: 9.7, z: 0.8 },
            gyro: { x: 0, y: 0, z: 0 },
            gps: syntheticGpsU2,
            timestamp: '2026-01-01T10:00:01.000Z',
          },
          {
            accel: { x: 0.6, y: 9.6, z: 0.7 },
            gyro: { x: 0, y: 0, z: 0 },
            gps: syntheticGpsU2,
            timestamp: '2026-01-01T10:00:02.000Z',
          },
        ],
      });
    expect(batchRes.status).toBe(200);
    expect(batchRes.body).toEqual({ processed: 2, alertsTriggered: 0 });

    const u1Sensors = await SensorData.find({ workerId: u1Id });
    expect(u1Sensors).toHaveLength(1);
    expect(u1Sensors[0].isFall).toBe(false);
    expect(u1Sensors[0].accel.magnitude).toBeCloseTo(Math.sqrt(1.2 ** 2 + 9.5 ** 2 + 1.8 ** 2), 4);
    expect(sentNotifications).toHaveLength(0);

    const historyRes = await request(app)
      .get(`/api/sensors/history/${u1Id}?limit=10`)
      .set('Authorization', `Bearer ${a1Token}`);
    expect(historyRes.status).toBe(200);
    expect(historyRes.body).toHaveLength(1);
    expect(historyRes.body[0].gps.lat).toBe(syntheticGpsU1.lat);
  });

  test('Simulated 3-stage fall creates FALL_DETECTED alert, notifies A1 only, and dedupes within 5 minutes', async () => {
    jest.useFakeTimers({
      doNotFake: [
        'nextTick',
        'setImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'hrtime',
        'performance',
      ],
    });

    const t0 = new Date('2026-01-01T11:00:00.000Z');
    jest.setSystemTime(t0);

    // Stage 1: Free-fall (< 3.0 m/s^2)
    const stage1 = await request(app)
      .post('/api/sensors/data')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({
        accel: { x: 0.5, y: 1.0, z: 1.5 },
        gyro: { x: 2.0, y: 1.5, z: 0.8 },
        gps: syntheticGpsU1,
        timestamp: t0.toISOString(),
      });
    expect(stage1.status).toBe(200);
    expect(stage1.body.alertTriggered).toBe(false);

    // Stage 2: Impact (> 25.0 m/s^2 within 500ms)
    const t1 = new Date(t0.getTime() + 300);
    jest.setSystemTime(t1);
    const stage2 = await request(app)
      .post('/api/sensors/data')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({
        accel: { x: 15, y: 20, z: 5 },
        gyro: { x: 5.0, y: 4.0, z: 2.0 },
        gps: syntheticGpsU1,
        timestamp: t1.toISOString(),
      });
    expect(stage2.status).toBe(200);
    expect(stage2.body.alertTriggered).toBe(false);

    // Stage 3: Stillness (< 2.5 m/s^2 after >= 3000ms post-impact)
    const t2 = new Date(t1.getTime() + 3200);
    jest.setSystemTime(t2);
    const stage3 = await request(app)
      .post('/api/sensors/data')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({
        accel: { x: 0.2, y: 0.2, z: 0.3 },
        gyro: { x: 0.01, y: 0.01, z: 0.01 },
        gps: syntheticGpsU1,
        timestamp: t2.toISOString(),
      });
    expect(stage3.status).toBe(200);
    expect(stage3.body.saved).toBe(true);
    expect(stage3.body.alertTriggered).toBe(true);
    expect(stage3.body.alertId).toBeDefined();
    expect(stage3.body.detection.isFall).toBe(true);
    fallAlertId = stage3.body.alertId;

    // Verify stored alert
    const storedAlert = await Alert.findById(fallAlertId);
    expect(storedAlert).not.toBeNull();
    expect(String(storedAlert.workerId)).toBe(u1Id);
    expect(String(storedAlert.supervisorId)).toBe(a1Id);
    expect(storedAlert.type).toBe('FALL_DETECTED');
    expect(storedAlert.status).toBe('SENT');
    expect(storedAlert.gps.lat).toBe(syntheticGpsU1.lat);

    // Verify mocked FCM targeted A1 only
    expect(sentNotifications).toHaveLength(1);
    expect(sentNotifications[0].fcmToken).toBe('fake-fcm-token-a1');
    expect(sentNotifications[0].alertData.type).toBe('FALL_DETECTED');
    expect(sentNotifications[0].alertData.workerName).toBe('User One');

    // Second fall sequence 60s later (< 5 min dedupe window) does NOT create a duplicate alert
    const tDup0 = new Date(t2.getTime() + 60000);
    jest.setSystemTime(tDup0);
    await request(app).post('/api/sensors/data').set('Authorization', `Bearer ${u1Token}`).send({
      accel: { x: 0.4, y: 0.9, z: 1.2 },
      gps: syntheticGpsU1,
      timestamp: tDup0.toISOString(),
    });
    const tDup1 = new Date(tDup0.getTime() + 250);
    jest.setSystemTime(tDup1);
    await request(app).post('/api/sensors/data').set('Authorization', `Bearer ${u1Token}`).send({
      accel: { x: 16, y: 20, z: 4 },
      gps: syntheticGpsU1,
      timestamp: tDup1.toISOString(),
    });
    const tDup2 = new Date(tDup1.getTime() + 3100);
    jest.setSystemTime(tDup2);
    const dupStage3 = await request(app).post('/api/sensors/data').set('Authorization', `Bearer ${u1Token}`).send({
      accel: { x: 0.1, y: 0.2, z: 0.1 },
      gps: syntheticGpsU1,
      timestamp: tDup2.toISOString(),
    });
    expect(dupStage3.status).toBe(200);
    expect(dupStage3.body.detection.isFall).toBe(true);
    expect(dupStage3.body.alertTriggered).toBe(false);

    const fallAlerts = await Alert.find({ workerId: u1Id, type: 'FALL_DETECTED' });
    expect(fallAlerts).toHaveLength(1);
    expect(sentNotifications).toHaveLength(1);

    jest.useRealTimers();
  });

  test('Manual SOS, alert acknowledge/resolve, unlinked SOS, and missing cancel/analytics baseline', async () => {
    // Manual SOS for linked U1 -> notifies A1
    const sosU1 = await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ gps: { lat: syntheticGpsU1.lat, lng: syntheticGpsU1.lng } });
    expect(sosU1.status).toBe(201);
    expect(sosU1.body.type).toBe('MANUAL_SOS');
    expect(sosU1.body.status).toBe('SENT');
    expect(sosU1.body.supervisorId).toBe(a1Id);
    sosAlertId = sosU1.body._id;
    expect(sentNotifications).toHaveLength(1);
    expect(sentNotifications[0].fcmToken).toBe('fake-fcm-token-a1');

    // Manual SOS for unlinked U3 -> persists without supervisorId or notification
    const sosU3 = await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u3Token}`)
      .send({ gps: { lat: syntheticGpsU3.lat, lng: syntheticGpsU3.lng } });
    expect(sosU3.status).toBe(201);
    expect(sosU3.body.type).toBe('MANUAL_SOS');
    expect(sosU3.body.supervisorId).toBeUndefined();
    expect(sentNotifications).toHaveLength(1);

    // A1 sees U1 alerts; A2 sees none
    const a1Alerts = await request(app)
      .get('/api/alerts')
      .set('Authorization', `Bearer ${a1Token}`);
    expect(a1Alerts.status).toBe(200);
    expect(a1Alerts.body.map(a => a._id)).toEqual(
      expect.arrayContaining([fallAlertId, sosAlertId])
    );

    const a2Alerts = await request(app)
      .get('/api/alerts')
      .set('Authorization', `Bearer ${a2Token}`);
    expect(a2Alerts.status).toBe(200);
    expect(a2Alerts.body).toEqual([]);

    // Acknowledge and resolve alert
    const ackRes = await request(app)
      .patch(`/api/alerts/${fallAlertId}/acknowledge`)
      .set('Authorization', `Bearer ${a1Token}`);
    expect(ackRes.status).toBe(200);
    expect(ackRes.body.status).toBe('ACKNOWLEDGED');

    const resolveRes = await request(app)
      .patch(`/api/alerts/${fallAlertId}/resolve`)
      .set('Authorization', `Bearer ${a1Token}`)
      .send({ notes: 'Supervisor verified worker is safe' });
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.status).toBe('RESOLVED');
    expect(resolveRes.body.notes).toBe('Supervisor verified worker is safe');
    expect(resolveRes.body.resolvedAt).toBeDefined();

    const dbResolved = await Alert.findById(fallAlertId);
    expect(dbResolved.status).toBe('RESOLVED');
    expect(dbResolved.resolvedAt).toBeInstanceOf(Date);

    // False-alert cancellation & missing analytics baseline check
    const cancelRes = await request(app)
      .patch(`/api/alerts/${sosAlertId}/cancel`)
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ reason: 'Accidental SOS press' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.status).toBe('CANCELLED');

    const analyticsRes = await request(app)
      .get('/api/alerts/analytics')
      .set('Authorization', `Bearer ${a1Token}`);
    expect(analyticsRes.status).toBe(404);
  });
});
