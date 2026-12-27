// ============================================================
// SafeNode Benchmark 2 — Sensor Ingestion Throughput (Autocannon)
// Local isolated Express + MongoMemoryServer + mocked FCM.
// ============================================================

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'safenode_bench_secret';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

const http = require('http');
const request = require('supertest');
const mongoose = require('mongoose');
const autocannon = require('autocannon');
const { MongoMemoryServer } = require('mongodb-memory-server');

const createApp = require('../app');
const { setNotificationHandler } = require('../services/notifications');

function runAutocannon({ url, token, connections, durationSec }) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      accel: { x: 1.1, y: 9.6, z: 1.2 },
      gyro: { x: 0.1, y: 0.1, z: 0.05 },
      gps: { lat: 28.6139, lng: 77.209, accuracy: 5, altitude: 220 },
    });

    const instance = autocannon({
      url,
      method: 'POST',
      connections,
      duration: durationSec,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: payload,
    }, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });
}

async function runIngestionBenchmark({ concurrencies = [10, 25, 50, 100], durationSec = 5 } = {}) {
  const mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri('safenode_bench_ingestion');
  await mongoose.connect(uri);

  setNotificationHandler(async () => 'mock-fcm');
  const app = createApp();
  const server = http.createServer(app);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const supId = (await request(app).post('/api/auth/supervisor/register').send({
      name: 'Bench Sup',
      email: 'bench-sup@example.test',
      phone: '9600000001',
      password: 'bench-password',
      site: 'Bench-Site',
    })).body.id;

    await request(app).post('/api/auth/worker/register').send({
      name: 'Bench Worker',
      employeeId: 'BENCH-001',
      email: 'bench-w1@example.test',
      phone: '8600000001',
      password: 'bench-password',
      site: 'Bench-Site',
      supervisorId: supId,
    });

    const workerToken = (await request(app).post('/api/auth/worker/login').send({
      email: 'bench-w1@example.test',
      password: 'bench-password',
    })).body.token;

    const targetUrl = `${baseUrl}/api/sensors/data`;

    // 1-second warm-up
    await runAutocannon({ url: targetUrl, token: workerToken, connections: 5, durationSec: 1 });

    const results = [];
    for (const c of concurrencies) {
      const cpuBefore = process.cpuUsage();
      const tBefore = process.hrtime.bigint();

      const res = await runAutocannon({
        url: targetUrl,
        token: workerToken,
        connections: c,
        durationSec,
      });

      const elapsedUs = Number(process.hrtime.bigint() - tBefore) / 1000;
      const cpuDelta = process.cpuUsage(cpuBefore);
      const cpuPct = Number((((cpuDelta.user + cpuDelta.system) / elapsedUs) * 100).toFixed(2));
      const rssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));

      const totalReqs = res.requests.total;
      const ok2xx = res['2xx'] || 0;
      const non2xxOrErr = (totalReqs - ok2xx) + (res.errors || 0) + (res.timeouts || 0);
      const failedPct = totalReqs > 0 ? Number(((non2xxOrErr / totalReqs) * 100).toFixed(2)) : 0;

      results.push({
        concurrency: c,
        durationSec,
        requestsPerSec: Number(res.requests.average.toFixed(2)),
        successfulCount: ok2xx,
        totalRequests: totalReqs,
        avgLatencyMs: Number(res.latency.average.toFixed(2)),
        p50LatencyMs: res.latency.p50,
        p95LatencyMs: res.latency.p97_5, // autocannon exposes p50, p75, p90, p97_5, p99
        p99LatencyMs: res.latency.p99,
        failedPct,
        processCpuPct: cpuPct,
        processRssMb: rssMb,
      });
    }

    return { results };
  } finally {
    setNotificationHandler(null);
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await mongoServer.stop();
  }
}

if (require.main === module) {
  runIngestionBenchmark().then((res) => {
    console.log(JSON.stringify(res, null, 2));
  });
}

module.exports = { runIngestionBenchmark };
