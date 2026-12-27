// ============================================================
// SafeNode — Phase 2 Authorization, Validation & Socket.IO Tests
// Uses isolated in-memory MongoDB, fake credentials,
// synthetic locations, mocked FCM, and real Socket.IO loopback.
// ============================================================

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'safenode_test_secret_phase2';
process.env.ALERT_CANCEL_WINDOW_MS = '60000';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

const http = require('http');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { io: ioClient } = require('socket.io-client');

const createApp = require('../app');
const { Alert } = require('../models');
const { initSocket, closeSocket } = require('../services/socket');
const { setNotificationHandler } = require('../services/notifications');

jest.setTimeout(120000);

function connectSocket(baseUrl, token) {
  return new Promise((resolve, reject) => {
    const client = ioClient(baseUrl, {
      auth: token ? { token } : undefined,
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    const timer = setTimeout(() => {
      client.close();
      reject(new Error('Socket connection timed out'));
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

describe('SafeNode Phase 2 Authorization, Validation & Socket Isolation', () => {
  let mongoServer;
  let app;
  let httpServer;
  let baseUrl;
  const sentNotifications = [];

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

  const gpsU1 = { lat: 28.6139, lng: 77.2090, accuracy: 5, altitude: 220 };
  const gpsU3 = { lat: 12.9716, lng: 77.5946, accuracy: 8, altitude: 920 };

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri('safenode_test_phase2');
    if (!uri.startsWith('mongodb://127.0.0.1') && !uri.startsWith('mongodb://localhost')) {
      throw new Error(`Refusing non-local test DB URI: ${uri}`);
    }

    await mongoose.connect(uri);
    app = createApp();
    httpServer = http.createServer(app);
    initSocket(httpServer);

    await new Promise((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => {
        const addr = httpServer.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    setNotificationHandler(async (fcmToken, alertData) => {
      sentNotifications.push({ fcmToken, alertData });
      return 'mock-fcm-id';
    });

    // Seed synthetic accounts A1, A2, U1->A1, U2->A2, unlinked U3
    const regA1 = await request(app).post('/api/auth/supervisor/register').send({
      name: 'Admin One',
      email: 'p2-a1@example.test',
      phone: '9100000001',
      password: 'password-a1',
      site: 'Site-A',
    });
    a1Id = regA1.body.id;

    const regA2 = await request(app).post('/api/auth/supervisor/register').send({
      name: 'Admin Two',
      email: 'p2-a2@example.test',
      phone: '9100000002',
      password: 'password-a2',
      site: 'Site-B',
    });
    a2Id = regA2.body.id;

    const regU1 = await request(app).post('/api/auth/worker/register').send({
      name: 'Worker One',
      employeeId: 'P2-EMP-001',
      email: 'p2-u1@example.test',
      phone: '8100000001',
      password: 'password-u1',
      site: 'Site-A',
      supervisorId: a1Id,
    });
    u1Id = regU1.body.id;

    const regU2 = await request(app).post('/api/auth/worker/register').send({
      name: 'Worker Two',
      employeeId: 'P2-EMP-002',
      email: 'p2-u2@example.test',
      phone: '8100000002',
      password: 'password-u2',
      site: 'Site-B',
      supervisorId: a2Id,
    });
    u2Id = regU2.body.id;

    const regU3 = await request(app).post('/api/auth/worker/register').send({
      name: 'Unlinked Worker',
      employeeId: 'P2-EMP-003',
      email: 'p2-u3@example.test',
      phone: '8100000003',
      password: 'password-u3',
      site: 'Site-C',
    });
    u3Id = regU3.body.id;

    a1Token = (await request(app).post('/api/auth/supervisor/login').send({
      email: 'p2-a1@example.test',
      password: 'password-a1',
    })).body.token;
    a2Token = (await request(app).post('/api/auth/supervisor/login').send({
      email: 'p2-a2@example.test',
      password: 'password-a2',
    })).body.token;
    u1Token = (await request(app).post('/api/auth/worker/login').send({
      email: 'p2-u1@example.test',
      password: 'password-u1',
    })).body.token;
    u2Token = (await request(app).post('/api/auth/worker/login').send({
      email: 'p2-u2@example.test',
      password: 'password-u2',
    })).body.token;
    u3Token = (await request(app).post('/api/auth/worker/login').send({
      email: 'p2-u3@example.test',
      password: 'password-u3',
    })).body.token;

    await request(app).put('/api/supervisors/fcm-token')
      .set('Authorization', `Bearer ${a1Token}`)
      .send({ token: 'fake-p2-fcm-a1' });
    await request(app).put('/api/supervisors/fcm-token')
      .set('Authorization', `Bearer ${a2Token}`)
      .send({ token: 'fake-p2-fcm-a2' });
  });

  afterAll(async () => {
    jest.useRealTimers();
    setNotificationHandler(null);
    await closeSocket();
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  beforeEach(() => {
    sentNotifications.length = 0;
  });

  test('Rejects unauthenticated, malformed, expired tokens and wrong-role calls', async () => {
    const noToken = await request(app).get('/api/alerts');
    expect(noToken.status).toBe(401);

    const badScheme = await request(app)
      .get('/api/alerts')
      .set('Authorization', `Token ${a1Token}`);
    expect(badScheme.status).toBe(401);

    const expiredToken = jwt.sign(
      { id: a1Id, role: 'supervisor' },
      process.env.JWT_SECRET,
      { expiresIn: -10 }
    );
    const expiredHttp = await request(app)
      .get('/api/alerts')
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expiredHttp.status).toBe(401);

    await expect(connectSocket(baseUrl, null)).rejects.toThrow(/Authentication error/);
    await expect(connectSocket(baseUrl, expiredToken)).rejects.toThrow(/Authentication error/);

    // Role isolation
    expect((await request(app).get('/api/workers/me').set('Authorization', `Bearer ${a1Token}`)).status).toBe(403);
    expect((await request(app).get('/api/supervisors/me').set('Authorization', `Bearer ${u1Token}`)).status).toBe(403);
    expect((await request(app).post('/api/sensors/data').set('Authorization', `Bearer ${a1Token}`).send({
      accel: { x: 1, y: 9.5, z: 1 },
    })).status).toBe(403);
    expect((await request(app).post('/api/alerts/sos').set('Authorization', `Bearer ${a1Token}`).send({})).status).toBe(403);
  });

  test('Validates coordinate ranges, numeric sensor readings, timestamps, IDs, and bounds', async () => {
    const badLat = await request(app)
      .post('/api/sensors/data')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ accel: { x: 1, y: 9.5, z: 1 }, gps: { lat: 95, lng: 77 } });
    expect(badLat.status).toBe(400);

    const nonNumericAccel = await request(app)
      .post('/api/sensors/data')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ accel: { x: 'bad', y: 9.5, z: 1 } });
    expect(nonNumericAccel.status).toBe(400);

    const badTimestamp = await request(app)
      .post('/api/sensors/data')
      .set('Authorization', `Bearer ${u1Token}`)
      .send({ accel: { x: 1, y: 9.5, z: 1 }, timestamp: 'not-a-date' });
    expect(badTimestamp.status).toBe(400);

    const badHistoryId = await request(app)
      .get('/api/sensors/history/not-an-object-id')
      .set('Authorization', `Bearer ${a1Token}`);
    expect(badHistoryId.status).toBe(400);

    const badLimit = await request(app)
      .get(`/api/sensors/history/${u1Id}?limit=9999`)
      .set('Authorization', `Bearer ${a1Token}`);
    expect(badLimit.status).toBe(400);

    const missingSupervisor = await request(app)
      .post('/api/auth/worker/register')
      .send({
        name: 'Bad Link Worker',
        employeeId: 'P2-EMP-999',
        email: 'p2-bad@example.test',
        phone: '8100000999',
        password: 'password',
        site: 'Site-X',
        supervisorId: new mongoose.Types.ObjectId().toString(),
      });
    expect(missingSupervisor.status).toBe(404);
  });

  test('A1 receives U1 sensor & alert updates; A2 gets none; unlinked U3 broadcasts to no admin', async () => {
    const sockA1 = await connectSocket(baseUrl, a1Token);
    const sockA2 = await connectSocket(baseUrl, a2Token);

    const a1Readings = [];
    const a2Readings = [];
    const a1Alerts = [];
    const a2Alerts = [];

    sockA1.on('sensor:reading', (p) => a1Readings.push(p));
    sockA2.on('sensor:reading', (p) => a2Readings.push(p));
    sockA1.on('alert:new', (p) => a1Alerts.push(p));
    sockA2.on('alert:new', (p) => a2Alerts.push(p));

    try {
      // U1 normal reading
      const normalRes = await request(app)
        .post('/api/sensors/data')
        .set('Authorization', `Bearer ${u1Token}`)
        .send({ accel: { x: 1.1, y: 9.6, z: 1.2 }, gps: gpsU1 });
      expect(normalRes.status).toBe(200);

      // U1 SOS alert
      const sosU1 = await request(app)
        .post('/api/alerts/sos')
        .set('Authorization', `Bearer ${u1Token}`)
        .send({ gps: { lat: gpsU1.lat, lng: gpsU1.lng } });
      expect(sosU1.status).toBe(201);
      const u1AlertId = sosU1.body._id;

      // Unlinked U3 SOS alert (must not broadcast to A1 or A2)
      const sosU3 = await request(app)
        .post('/api/alerts/sos')
        .set('Authorization', `Bearer ${u3Token}`)
        .send({ gps: { lat: gpsU3.lat, lng: gpsU3.lng } });
      expect(sosU3.status).toBe(201);
      expect(sosU3.body.supervisorId).toBeUndefined();

      await new Promise((r) => setTimeout(r, 150));

      expect(a1Readings).toHaveLength(1);
      expect(a1Readings[0].workerId).toBe(u1Id);
      expect(a1Alerts).toHaveLength(1);
      expect(a1Alerts[0].alertId).toBe(u1AlertId);

      // A2 receives zero U1 or U3 payloads
      expect(a2Readings).toHaveLength(0);
      expect(a2Alerts).toHaveLength(0);

      // HTTP cross-tenant checks
      expect((await request(app).get(`/api/sensors/history/${u1Id}`).set('Authorization', `Bearer ${a1Token}`)).status).toBe(200);
      expect((await request(app).get(`/api/sensors/history/${u1Id}`).set('Authorization', `Bearer ${a2Token}`)).status).toBe(403);
      expect((await request(app).get(`/api/sensors/history/${u1Id}`).set('Authorization', `Bearer ${u2Token}`)).status).toBe(403);
      expect((await request(app).get(`/api/sensors/history/${u1Id}`).set('Authorization', `Bearer ${u1Token}`)).status).toBe(200);

      // Only assigned A1 can acknowledge/resolve U1 alert
      expect((await request(app).patch(`/api/alerts/${u1AlertId}/acknowledge`).set('Authorization', `Bearer ${a2Token}`)).status).toBe(403);
      expect((await request(app).patch(`/api/alerts/${u1AlertId}/resolve`).set('Authorization', `Bearer ${a2Token}`).send({ notes: 'nope' })).status).toBe(403);
      expect((await request(app).patch(`/api/alerts/${u1AlertId}/resolve`).set('Authorization', `Bearer ${u1Token}`).send({ notes: 'nope' })).status).toBe(403);
      expect((await request(app).patch(`/api/alerts/${u1AlertId}/resolve`).set('Authorization', `Bearer ${a1Token}`).send({ notes: 'A1 handled' })).status).toBe(200);
    } finally {
      sockA1.close();
      sockA2.close();
    }
  });

  test('Confirmed reassignment immediately revokes A1 open socket & HTTP access and grants A2', async () => {
    const sockA1 = await connectSocket(baseUrl, a1Token);
    const sockA2 = await connectSocket(baseUrl, a2Token);

    const a1FutureAlerts = [];
    const a2FutureAlerts = [];
    const a1Revoked = [];

    sockA1.on('alert:new', (p) => a1FutureAlerts.push(p));
    sockA1.on('assignment:revoked', (p) => a1Revoked.push(p));
    sockA2.on('alert:new', (p) => a2FutureAlerts.push(p));

    try {
      // U1 requests reassignment to A2
      const linkReq = await request(app)
        .post('/api/workers/link-request')
        .set('Authorization', `Bearer ${u1Token}`)
        .send({ supervisorId: a2Id });
      expect(linkReq.status).toBe(200);
      expect(linkReq.body.linkStatus).toBe('PENDING');

      // A1 cannot approve A2's request
      const wrongApprove = await request(app)
        .patch(`/api/supervisors/workers/${u1Id}/approve-link`)
        .set('Authorization', `Bearer ${a1Token}`);
      expect(wrongApprove.status).toBe(403);

      // A2 approves reassignment
      const approveRes = await request(app)
        .patch(`/api/supervisors/workers/${u1Id}/approve-link`)
        .set('Authorization', `Bearer ${a2Token}`);
      expect(approveRes.status).toBe(200);
      expect(approveRes.body.supervisorId).toBe(a2Id);
      expect(approveRes.body.previousSupervisorId).toBe(a1Id);

      // U1 triggers new SOS after reassignment
      const postReassignSos = await request(app)
        .post('/api/alerts/sos')
        .set('Authorization', `Bearer ${u1Token}`)
        .send({ gps: { lat: gpsU1.lat, lng: gpsU1.lng } });
      expect(postReassignSos.status).toBe(201);
      expect(postReassignSos.body.supervisorId).toBe(a2Id);

      await new Promise((r) => setTimeout(r, 150));

      // Old admin A1 got revoked and receives zero future updates on open socket
      expect(a1Revoked.map(r => r.workerId)).toContain(u1Id);
      expect(a1FutureAlerts).toHaveLength(0);

      // New admin A2 receives U1's alert
      expect(a2FutureAlerts).toHaveLength(1);
      expect(a2FutureAlerts[0].alertId).toBe(postReassignSos.body._id);

      // A1 loses HTTP history & alert access to U1
      expect((await request(app).get(`/api/sensors/history/${u1Id}`).set('Authorization', `Bearer ${a1Token}`)).status).toBe(403);
      expect((await request(app).get(`/api/sensors/history/${u1Id}`).set('Authorization', `Bearer ${a2Token}`)).status).toBe(200);

      const a1AlertList = await request(app).get('/api/alerts').set('Authorization', `Bearer ${a1Token}`);
      expect(a1AlertList.body.some(a => String(a.workerId?._id || a.workerId) === u1Id)).toBe(false);
    } finally {
      sockA1.close();
      sockA2.close();
    }
  });

  test('Worker cancellation rules: owner can cancel SENT within window, blocked after acknowledge or expiry', async () => {
    // U2 creates SOS (assigned to A2)
    const sosRes = await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u2Token}`)
      .send({});
    expect(sosRes.status).toBe(201);
    const alertId = sosRes.body._id;

    // U1 cannot cancel U2's alert; A2 cannot use worker cancel endpoint
    expect((await request(app).patch(`/api/alerts/${alertId}/cancel`).set('Authorization', `Bearer ${u1Token}`).send({})).status).toBe(403);
    expect((await request(app).patch(`/api/alerts/${alertId}/cancel`).set('Authorization', `Bearer ${a2Token}`).send({})).status).toBe(403);

    // U2 cancels own eligible SENT alert
    const cancelOk = await request(app)
      .patch(`/api/alerts/${alertId}/cancel`)
      .set('Authorization', `Bearer ${u2Token}`)
      .send({ reason: 'False trigger' });
    expect(cancelOk.status).toBe(200);
    expect(cancelOk.body.status).toBe('CANCELLED');

    // A2 cannot resolve an already cancelled alert
    expect((await request(app).patch(`/api/alerts/${alertId}/resolve`).set('Authorization', `Bearer ${a2Token}`).send({})).status).toBe(409);

    // Once acknowledged, worker cannot cancel
    const sos2 = await request(app)
      .post('/api/alerts/sos')
      .set('Authorization', `Bearer ${u2Token}`)
      .send({});
    const alert2Id = sos2.body._id;
    expect((await request(app).patch(`/api/alerts/${alert2Id}/acknowledge`).set('Authorization', `Bearer ${a2Token}`)).status).toBe(200);
    expect((await request(app).patch(`/api/alerts/${alert2Id}/cancel`).set('Authorization', `Bearer ${u2Token}`).send({})).status).toBe(409);

    // Expired cancellation window is rejected
    const expiredSos = await Alert.create({
      workerId: u2Id,
      supervisorId: a2Id,
      type: 'MANUAL_SOS',
      status: 'SENT',
      timestamp: new Date(Date.now() - 120000),
    });
    const expiredCancel = await request(app)
      .patch(`/api/alerts/${expiredSos._id}/cancel`)
      .set('Authorization', `Bearer ${u2Token}`)
      .send({});
    expect(expiredCancel.status).toBe(409);
    expect(expiredCancel.body.error).toBe('Cancellation window expired');
  });
});
