// ============================================================
// SafeNode Benchmark 1 — MongoDB Query & Index Optimization
// Isolated MongoMemoryServer, synthetic data only.
// ============================================================

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { Alert, SensorData, Worker } = require('../models');

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(3));
}

function summarize(timings) {
  const sorted = [...timings].sort((a, b) => a - b);
  const avg = timings.reduce((a, b) => a + b, 0) / timings.length;
  return {
    avgMs: Number(avg.toFixed(3)),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
  };
}

function getStage(plan) {
  if (!plan) return 'UNKNOWN';
  if (plan.stage === 'COLLSCAN' || plan.stage === 'IXSCAN') return plan.stage;
  if (plan.inputStage) return getStage(plan.inputStage);
  if (Array.isArray(plan.inputStages) && plan.inputStages.length > 0) {
    return getStage(plan.inputStages[0]);
  }
  return plan.stage || 'UNKNOWN';
}

function extractExplainInfo(explain) {
  if (explain && explain.queryPlanner && explain.executionStats) {
    return {
      stage: getStage(explain.queryPlanner.winningPlan),
      docsExamined: explain.executionStats.totalDocsExamined,
      keysExamined: explain.executionStats.totalKeysExamined,
    };
  }
  if (explain && Array.isArray(explain.stages) && explain.stages[0] && explain.stages[0].$cursor) {
    const cur = explain.stages[0].$cursor;
    return {
      stage: getStage(cur.queryPlanner && cur.queryPlanner.winningPlan),
      docsExamined: cur.executionStats ? cur.executionStats.totalDocsExamined : null,
      keysExamined: cur.executionStats ? cur.executionStats.totalKeysExamined : null,
    };
  }
  return { stage: 'TIMESERIES_BUCKET_SCAN', docsExamined: null, keysExamined: null };
}

async function timeRepeated(fn, warmup = 5, runs = 40) {
  for (let i = 0; i < warmup; i += 1) await fn();
  const times = [];
  for (let i = 0; i < runs; i += 1) {
    const t0 = process.hrtime.bigint();
    await fn();
    times.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  return summarize(times);
}

async function runDatabaseBenchmark({ alertCount = 5000, sensorCount = 5000 } = {}) {
  const mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri(`safenode_bench_db_${alertCount}`);
  await mongoose.connect(uri);

  try {
    const adminInfo = await mongoose.connection.db.admin().serverInfo();
    const supervisors = Array.from({ length: 10 }, () => new mongoose.Types.ObjectId());
    const workers = Array.from({ length: 50 }, () => new mongoose.Types.ObjectId());
    const statuses = ['SENT', 'ACKNOWLEDGED', 'RESOLVED', 'CANCELLED'];
    const baseTime = new Date('2026-04-01T00:00:00.000Z').getTime();

    const alertDocs = [];
    for (let i = 0; i < alertCount; i += 1) {
      const supIdx = i % supervisors.length;
      const wrkIdx = i % workers.length;
      alertDocs.push({
        workerId: workers[wrkIdx],
        supervisorId: supervisors[supIdx],
        type: 'MANUAL_SOS',
        status: statuses[i % statuses.length],
        version: 1,
        deliveryStatus: 'SKIPPED',
        timestamp: new Date(baseTime + i * 1000),
        updatedAt: new Date(baseTime + i * 1000),
      });
    }
    await Alert.insertMany(alertDocs);

    const sensorDocs = [];
    for (let i = 0; i < sensorCount; i += 1) {
      sensorDocs.push({
        workerId: workers[i % workers.length],
        timestamp: new Date(baseTime + i * 1000),
        accel: { x: 1.0, y: 9.7, z: 0.5, magnitude: 9.76 },
        gps: { lat: 28.6139, lng: 77.209, accuracy: 5, altitude: 220 },
        isFall: false,
        isInactive: false,
      });
    }
    await SensorData.insertMany(sensorDocs);

    const targetSup = supervisors[0];
    const targetWorker = workers[0];
    const syncSince = new Date(baseTime + Math.floor(alertCount * 0.8) * 1000);

    const unresolvedFilter = { supervisorId: targetSup, status: { $in: ['SENT', 'ACKNOWLEDGED'] } };
    const activeFilter = { supervisorId: targetSup, status: 'SENT' };
    const syncFilter = { supervisorId: targetSup, updatedAt: { $gte: syncSince } };

    // Drop secondary Alert indexes for before baseline
    await Alert.collection.dropIndexes();

    const beforeUnresolvedExplain = await Alert.collection.find(unresolvedFilter).sort({ timestamp: -1 }).limit(50).explain('executionStats');
    const beforeUnresolvedTime = await timeRepeated(() => Alert.find(unresolvedFilter).sort({ timestamp: -1 }).limit(50).lean());

    const beforeActiveExplain = await Alert.collection.find(activeFilter).sort({ timestamp: -1 }).limit(50).explain('executionStats');
    const beforeActiveTime = await timeRepeated(() => Alert.find(activeFilter).sort({ timestamp: -1 }).limit(50).lean());

    const beforeSyncExplain = await Alert.collection.find(syncFilter).sort({ updatedAt: 1, _id: 1 }).limit(100).explain('executionStats');
    const beforeSyncTime = await timeRepeated(() => Alert.find(syncFilter).sort({ updatedAt: 1, _id: 1 }).limit(100).lean());

    const beforePaginatedTime = await timeRepeated(() => Alert.find({ supervisorId: targetSup }).sort({ timestamp: -1 }).skip(50).limit(25).lean());

    // Restore compound indexes for after measurement
    await Alert.syncIndexes();
    await Worker.syncIndexes();

    const afterUnresolvedExplain = await Alert.collection.find(unresolvedFilter).sort({ timestamp: -1 }).limit(50).explain('executionStats');
    const afterUnresolvedTime = await timeRepeated(() => Alert.find(unresolvedFilter).sort({ timestamp: -1 }).limit(50).lean());

    const afterActiveExplain = await Alert.collection.find(activeFilter).sort({ timestamp: -1 }).limit(50).explain('executionStats');
    const afterActiveTime = await timeRepeated(() => Alert.find(activeFilter).sort({ timestamp: -1 }).limit(50).lean());

    const afterSyncExplain = await Alert.collection.find(syncFilter).sort({ updatedAt: 1, _id: 1 }).limit(100).explain('executionStats');
    const afterSyncTime = await timeRepeated(() => Alert.find(syncFilter).sort({ updatedAt: 1, _id: 1 }).limit(100).lean());

    const afterPaginatedTime = await timeRepeated(() => Alert.find({ supervisorId: targetSup }).sort({ timestamp: -1 }).skip(50).limit(25).lean());

    const sensorHistoryExplain = await SensorData.collection.find({ workerId: targetWorker }).sort({ timestamp: -1 }).limit(100).explain('executionStats');
    const sensorExplainInfo = extractExplainInfo(sensorHistoryExplain);
    const sensorHistoryTime = await timeRepeated(() => SensorData.find({ workerId: targetWorker }).sort({ timestamp: -1 }).limit(100).lean());

    const pctReduction = (before, after) =>
      before > 0 ? Number((((before - after) / before) * 100).toFixed(2)) : 0;

    return {
      mongoVersion: adminInfo.version,
      alertCount,
      sensorCount,
      warmupRuns: 5,
      measuredRuns: 40,
      queries: {
        supervisorUnresolvedAlerts: {
          before: {
            stage: getStage(beforeUnresolvedExplain.queryPlanner.winningPlan),
            docsExamined: beforeUnresolvedExplain.executionStats.totalDocsExamined,
            keysExamined: beforeUnresolvedExplain.executionStats.totalKeysExamined,
            ...beforeUnresolvedTime,
          },
          after: {
            stage: getStage(afterUnresolvedExplain.queryPlanner.winningPlan),
            docsExamined: afterUnresolvedExplain.executionStats.totalDocsExamined,
            keysExamined: afterUnresolvedExplain.executionStats.totalKeysExamined,
            ...afterUnresolvedTime,
          },
          docsExaminedReductionPct: pctReduction(
            beforeUnresolvedExplain.executionStats.totalDocsExamined,
            afterUnresolvedExplain.executionStats.totalDocsExamined
          ),
          avgLatencyImprovementPct: pctReduction(beforeUnresolvedTime.avgMs, afterUnresolvedTime.avgMs),
        },
        activeSentAlerts: {
          before: {
            stage: getStage(beforeActiveExplain.queryPlanner.winningPlan),
            docsExamined: beforeActiveExplain.executionStats.totalDocsExamined,
            keysExamined: beforeActiveExplain.executionStats.totalKeysExamined,
            ...beforeActiveTime,
          },
          after: {
            stage: getStage(afterActiveExplain.queryPlanner.winningPlan),
            docsExamined: afterActiveExplain.executionStats.totalDocsExamined,
            keysExamined: afterActiveExplain.executionStats.totalKeysExamined,
            ...afterActiveTime,
          },
          docsExaminedReductionPct: pctReduction(
            beforeActiveExplain.executionStats.totalDocsExamined,
            afterActiveExplain.executionStats.totalDocsExamined
          ),
          avgLatencyImprovementPct: pctReduction(beforeActiveTime.avgMs, afterActiveTime.avgMs),
        },
        alertSyncCursor: {
          before: {
            stage: getStage(beforeSyncExplain.queryPlanner.winningPlan),
            docsExamined: beforeSyncExplain.executionStats.totalDocsExamined,
            ...beforeSyncTime,
          },
          after: {
            stage: getStage(afterSyncExplain.queryPlanner.winningPlan),
            docsExamined: afterSyncExplain.executionStats.totalDocsExamined,
            keysExamined: afterSyncExplain.executionStats.totalKeysExamined,
            ...afterSyncTime,
          },
          docsExaminedReductionPct: pctReduction(
            beforeSyncExplain.executionStats.totalDocsExamined,
            afterSyncExplain.executionStats.totalDocsExamined
          ),
          avgLatencyImprovementPct: pctReduction(beforeSyncTime.avgMs, afterSyncTime.avgMs),
        },
        paginatedAlertList: {
          before: beforePaginatedTime,
          after: afterPaginatedTime,
          avgLatencyImprovementPct: pctReduction(beforePaginatedTime.avgMs, afterPaginatedTime.avgMs),
        },
        workerSensorHistoryTimeSeries: {
          ...sensorExplainInfo,
          ...sensorHistoryTime,
        },
      },
    };
  } finally {
    await mongoose.disconnect();
    await mongoServer.stop();
  }
}

if (require.main === module) {
  runDatabaseBenchmark().then((res) => {
    console.log(JSON.stringify(res, null, 2));
  });
}

module.exports = { runDatabaseBenchmark };
