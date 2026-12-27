// ============================================================
// SafeNode — Unified Benchmark Runner
// Executes all 4 isolated benchmarks and prints JSON report.
// ============================================================

const os = require('os');
const { runDatabaseBenchmark } = require('./database.benchmark');
const { runIngestionBenchmark } = require('./ingestion.benchmark');
const { runSocketBenchmark } = require('./socket.benchmark');
const { runIdempotencyBenchmark } = require('./idempotency.benchmark');

async function main() {
  const cpus = os.cpus();
  const environment = {
    os: `${os.type()} ${os.release()} (${os.arch()})`,
    nodeVersion: process.version,
    cpuModel: cpus.length > 0 ? cpus[0].model : 'unknown',
    cpuCores: cpus.length,
    totalRamGb: Number((os.totalmem() / (1024 ** 3)).toFixed(2)),
    timestamp: new Date().toISOString(),
  };

  const database5k = await runDatabaseBenchmark({ alertCount: 5000, sensorCount: 5000 });
  const database15k = await runDatabaseBenchmark({ alertCount: 15000, sensorCount: 10000 });
  const ingestion = await runIngestionBenchmark({ concurrencies: [10, 25, 50, 100], durationSec: 5 });
  const socket = await runSocketBenchmark({ sampleSize: 50, warmupRuns: 5 });
  const idempotency = await runIdempotencyBenchmark({ uniqueEvents: 25, duplicatesPerEvent: 4 });

  const report = {
    environment,
    database5k,
    database15k,
    ingestion,
    socket,
    idempotency,
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('Benchmark error:', err);
  process.exit(1);
});
