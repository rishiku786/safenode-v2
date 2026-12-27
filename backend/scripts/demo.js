// ============================================================
// SafeNode — Isolated Recruiter & Interview Demo Runner
// Run: cd backend && npm run demo
// Interactive UI mode: cd backend && npm run demo -- --serve
// Uses isolated MongoMemoryServer, synthetic fixtures, mocked FCM.
// ============================================================

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'safenode_demo_ephemeral_secret';
process.env.ENABLE_DEMO = 'true';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

const http = require('http');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { io: ioClient } = require('socket.io-client');

const createApp = require('../app');
const { initSocket, closeSocket } = require('../services/socket');
const { setNotificationHandler } = require('../services/notifications');
const { Alert } = require('../models');

async function runDemo() {
  const serveMode = process.argv.includes('--serve');
  const mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri('safenode_demo_db');
  await mongoose.connect(uri);

  let mockedPushCount = 0;
  setNotificationHandler(async (fcmToken, alertData) => {
    mockedPushCount += 1;
    console.log(`   [MockFCM] Push simulated -> token=${fcmToken}, type=${alertData.type}, worker=${alertData.workerName}`);
    return 'mock-demo-fcm';
  });

  const app = createApp();
  const server = http.createServer(app);
  initSocket(server);

  const port = serveMode ? Number(process.env.DEMO_PORT || 5050) : 0;
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const actualPort = server.address().port;
  const baseUrl = `http://127.0.0.1:${actualPort}`;

  console.log('\n============================================================');
  console.log('SafeNode V2 — Isolated Local Demonstration (Synthetic Only)');
  console.log('============================================================');
  console.log(`Server: ${baseUrl} | Swagger: ${baseUrl}/api-docs | Demo UI: ${baseUrl}/demo`);

  // 1-4: Create A1, A2, U1 (linked to A1)
  const a1Id = (await request(app).post('/api/auth/supervisor/register').send({
    name: 'Admin One (A1)',
    email: 'a1@example.test',
    phone: '9000000001',
    password: 'demo-password-a1',
    site: 'Mine Block-1',
  })).body.id;

  const a2Id = (await request(app).post('/api/auth/supervisor/register').send({
    name: 'Admin Two (A2)',
    email: 'a2@example.test',
    phone: '9000000002',
    password: 'demo-password-a2',
    site: 'Mine Block-2',
  })).body.id;

  const u1Id = (await request(app).post('/api/auth/worker/register').send({
    name: 'Worker One (U1)',
    employeeId: 'DEMO-EMP-001',
    email: 'u1@example.test',
    phone: '8000000001',
    password: 'demo-password-u1',
    site: 'Mine Block-1',
    supervisorId: a1Id,
  })).body.id;

  const a1Token = (await request(app).post('/api/auth/supervisor/login').send({
    email: 'a1@example.test',
    password: 'demo-password-a1',
  })).body.token;
  const a2Token = (await request(app).post('/api/auth/supervisor/login').send({
    email: 'a2@example.test',
    password: 'demo-password-a2',
  })).body.token;
  const u1Token = (await request(app).post('/api/auth/worker/login').send({
    email: 'u1@example.test',
    password: 'demo-password-u1',
  })).body.token;

  await request(app).put('/api/supervisors/fcm-token').set('Authorization', `Bearer ${a1Token}`).send({ token: 'demo-fcm-a1' });
  console.log(`1-5. Created synthetic accounts A1=${a1Id}, A2=${a2Id}, U1=${u1Id} (linked to A1).`);

  // 6. Connect simulated Socket.IO clients A1 and A2
  const connectSock = (token) => new Promise((resolve, reject) => {
    const s = ioClient(baseUrl, { auth: { token }, transports: ['websocket'], reconnection: false });
    s.once('connect', () => resolve(s));
    s.once('connect_error', reject);
  });

  let sockA1 = await connectSock(a1Token);
  const sockA2 = await connectSock(a2Token);

  const a1SocketEvents = [];
  const a2SocketEvents = [];
  sockA1.on('alert:new', (e) => a1SocketEvents.push(e));
  sockA2.on('alert:new', (e) => a2SocketEvents.push(e));
  console.log('6. Connected authenticated Socket.IO clients for A1 and A2.');

  // 7. Send normal synthetic sensor reading
  const normal = await request(app)
    .post('/api/sensors/data')
    .set('Authorization', `Bearer ${u1Token}`)
    .send({
      eventId: 'demo-normal-1',
      accel: { x: 1.2, y: 9.5, z: 1.8 },
      gyro: { x: 0.1, y: 0.1, z: 0.05 },
      gps: { lat: 28.6139, lng: 77.2090, accuracy: 5 },
    });
  console.log(`7. Normal reading ingested: saved=${normal.body.saved}, alertTriggered=${normal.body.alertTriggered}`);

  // 8-9. Submit simulated alert event -> A1 receives, A2 receives nothing
  const sosRes = await request(app)
    .post('/api/alerts/sos')
    .set('Authorization', `Bearer ${u1Token}`)
    .send({ eventId: 'demo-sos-1', gps: { lat: 28.6139, lng: 77.2090 } });
  await new Promise((r) => setTimeout(r, 80));
  console.log(`8-9. Simulated SOS ${sosRes.body._id} created. A1 socket events=${a1SocketEvents.length}, A2 socket events=${a2SocketEvents.length}`);

  // 10. Duplicate event prevention
  const dupRes = await request(app)
    .post('/api/alerts/sos')
    .set('Authorization', `Bearer ${u1Token}`)
    .send({ eventId: 'demo-sos-1', gps: { lat: 28.6139, lng: 77.2090 } });
  console.log(`10. Replayed same eventId -> status=${dupRes.status}, duplicate=${dupRes.body.duplicate}, alertId=${dupRes.body._id}`);

  // 11-14. Disconnect A1, generate offline event, reconnect A1 & sync
  const lastSeenIso = new Date().toISOString();
  sockA1.close();
  console.log('11. Disconnected A1 Socket.IO client.');

  const sosOffline = await request(app)
    .post('/api/alerts/sos')
    .set('Authorization', `Bearer ${u1Token}`)
    .send({ eventId: 'demo-sos-offline-2', gps: { lat: 28.6145, lng: 77.2095 } });
  console.log(`12. Generated simulated event while A1 offline: ${sosOffline.body._id}`);

  sockA1 = await connectSock(a1Token);
  const syncAck = await new Promise((resolve) => sockA1.emit('alerts:sync', { since: lastSeenIso }, resolve));
  console.log(`13-14. A1 reconnected and synced missed alerts: count=${syncAck.alerts.length}`);

  // 15. Acknowledge and resolve
  await request(app).patch(`/api/alerts/${sosRes.body._id}/acknowledge`).set('Authorization', `Bearer ${a1Token}`);
  const resolved = await request(app)
    .patch(`/api/alerts/${sosRes.body._id}/resolve`)
    .set('Authorization', `Bearer ${a1Token}`)
    .send({ notes: 'Demo completed safely' });
  console.log(`15. Alert ${sosRes.body._id} acknowledged & resolved (status=${resolved.body.status}, version=${resolved.body.version}).`);

  const totalAlertsInDb = await Alert.countDocuments({ workerId: u1Id });
  console.log('\n---------------- DEMO SUMMARY ----------------');
  console.log(`Logical alerts persisted for U1: ${totalAlertsInDb} (expected 2)`);
  console.log(`A1 live socket deliveries: ${a1SocketEvents.length} | A2 cross-tenant leaks: ${a2SocketEvents.length}`);
  console.log(`Mock FCM notifications triggered: ${mockedPushCount}`);
  console.log('----------------------------------------------\n');

  if (serveMode) {
    console.log(`Interactive browser demo active at ${baseUrl}/demo (Press Ctrl+C to stop)`);
    process.on('SIGINT', async () => {
      sockA1.close();
      sockA2.close();
      await closeSocket();
      server.close();
      await mongoose.disconnect();
      await mongoServer.stop();
      process.exit(0);
    });
  } else {
    sockA1.close();
    sockA2.close();
    setNotificationHandler(null);
    await closeSocket();
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await mongoServer.stop();
  }
}

runDemo().catch((err) => {
  console.error('Demo failed:', err);
  process.exit(1);
});
