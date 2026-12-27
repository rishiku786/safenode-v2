// ============================================================
// SafeNode Benchmark 3 — Socket.IO Alert Delivery & Sync Latency
// Measures local backend alert creation -> supervisor socket receipt.
// ============================================================

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'safenode_bench_socket_secret';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

const http = require('http');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { io: ioClient } = require('socket.io-client');

const createApp = require('../app');
const { initSocket, closeSocket } = require('../services/socket');
const { setNotificationHandler } = require('../services/notifications');

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(3));
}

async function runSocketBenchmark({ sampleSize = 50, warmupRuns = 5 } = {}) {
  const mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri('safenode_bench_socket');
  await mongoose.connect(uri);

  setNotificationHandler(async () => 'mock-fcm');
  const app = createApp();
  const server = http.createServer(app);
  initSocket(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  let supSocket;
  try {
    const supId = (await request(app).post('/api/auth/supervisor/register').send({
      name: 'Socket Sup',
      email: 'sock-a1@example.test',
      phone: '9700000001',
      password: 'bench-password',
      site: 'Socket-Site',
    })).body.id;

    await request(app).post('/api/auth/worker/register').send({
      name: 'Socket Worker',
      employeeId: 'SOCK-001',
      email: 'sock-u1@example.test',
      phone: '8700000001',
      password: 'bench-password',
      site: 'Socket-Site',
      supervisorId: supId,
    });

    const supToken = (await request(app).post('/api/auth/supervisor/login').send({
      email: 'sock-a1@example.test',
      password: 'bench-password',
    })).body.token;

    const workerToken = (await request(app).post('/api/auth/worker/login').send({
      email: 'sock-u1@example.test',
      password: 'bench-password',
    })).body.token;

    supSocket = await new Promise((resolve, reject) => {
      const client = ioClient(baseUrl, {
        auth: { token: supToken },
        transports: ['websocket'],
        reconnection: false,
      });
      client.once('connect', () => resolve(client));
      client.once('connect_error', reject);
    });

    const seenAlertIds = new Set();
    let duplicateDeliveries = 0;
    const pendingResolvers = new Map();

    supSocket.on('alert:new', (payload) => {
      if (seenAlertIds.has(payload.alertId)) {
        duplicateDeliveries += 1;
      }
      seenAlertIds.add(payload.alertId);
      const resolver = pendingResolvers.get(payload.alertId);
      if (resolver) {
        pendingResolvers.delete(payload.alertId);
        resolver(process.hrtime.bigint());
      }
    });

    const latenciesMs = [];
    const total = warmupRuns + sampleSize;

    for (let i = 0; i < total; i += 1) {
      const tStart = process.hrtime.bigint();
      let receivedAt = null;

      const waitDelivery = new Promise((resolve) => {
        const res = request(app)
          .post('/api/alerts/sos')
          .set('Authorization', `Bearer ${workerToken}`)
          .send({
            eventId: `sock-bench-${i}`,
            gps: { lat: 28.6139, lng: 77.209 },
          });

        res.then((httpRes) => {
          const aid = httpRes.body._id;
          if (seenAlertIds.has(aid)) {
            resolve(process.hrtime.bigint());
          } else {
            pendingResolvers.set(aid, resolve);
          }
        });
      });

      receivedAt = await waitDelivery;
      const ms = Number(receivedAt - tStart) / 1e6;
      if (i >= warmupRuns) {
        latenciesMs.push(ms);
      }
    }

    // Measure reconnect missed-alert sync duration across all persisted alerts
    const syncStart = process.hrtime.bigint();
    const syncAck = await new Promise((resolve) => {
      supSocket.emit('alerts:sync', { limit: 100 }, resolve);
    });
    const syncDurationMs = Number((Number(process.hrtime.bigint() - syncStart) / 1e6).toFixed(3));

    const sorted = [...latenciesMs].sort((a, b) => a - b);
    const avgMs = Number((latenciesMs.reduce((a, b) => a + b, 0) / latenciesMs.length).toFixed(3));

    return {
      warmupRuns,
      sampleSize,
      successfulDeliveries: latenciesMs.length,
      avgLatencyMs: avgMs,
      medianLatencyMs: percentile(sorted, 50),
      p95LatencyMs: percentile(sorted, 95),
      reconnectSyncDurationMs: syncDurationMs,
      syncedAlertCount: syncAck.ok ? syncAck.alerts.length : 0,
      duplicateDeliveryCount: duplicateDeliveries,
    };
  } finally {
    if (supSocket) supSocket.close();
    setNotificationHandler(null);
    await closeSocket();
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await mongoServer.stop();
  }
}

if (require.main === module) {
  runSocketBenchmark().then((res) => {
    console.log(JSON.stringify(res, null, 2));
  });
}

module.exports = { runSocketBenchmark };
