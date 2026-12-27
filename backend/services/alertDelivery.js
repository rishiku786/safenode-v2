// ============================================================
// SafeNode — Durable Alert Delivery, Bounded Retries & Idempotency
// ============================================================

const { Alert, Worker, EventReceipt } = require('../models');
const { sendAlertNotification } = require('./notifications');
const { emitToAuthorizedSupervisor, emitToWorker } = require('./socket');
const { incrementCounter } = require('./metrics');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getRetryConfig(options = {}) {
  const maxAttempts = Number.isInteger(options.maxAttempts) && options.maxAttempts > 0
    ? options.maxAttempts
    : (Number(process.env.ALERT_RETRY_MAX) > 0 ? Number(process.env.ALERT_RETRY_MAX) : 3);
  const retryBaseMs = Number.isFinite(options.retryBaseMs) && options.retryBaseMs >= 0
    ? options.retryBaseMs
    : (process.env.NODE_ENV === 'test' ? 15 : 250);
  return { maxAttempts, retryBaseMs };
}

/**
 * Emit persisted alert to authorized Socket.IO rooms, then run bounded
 * push-notification retries while rechecking assignment & alert status.
 */
async function deliverAlertWithRetry(alertId, options = {}) {
  const { maxAttempts, retryBaseMs } = getRetryConfig(options);

  const initialAlert = await Alert.findById(alertId);
  if (!initialAlert) {
    return { status: 'MISSING', attempts: 0 };
  }

  const initialWorker = await Worker.findById(initialAlert.workerId).populate('supervisorId');
  if (!initialWorker) {
    await Alert.findByIdAndUpdate(alertId, {
      deliveryStatus: 'SKIPPED',
      lastDeliveryError: 'Worker not found',
      updatedAt: new Date(),
    });
    return { status: 'SKIPPED', attempts: 0 };
  }

  const socketPayload = {
    alertId: String(initialAlert._id),
    workerId: String(initialWorker._id),
    workerName: initialWorker.name,
    site: initialWorker.site,
    type: initialAlert.type,
    status: initialAlert.status,
    version: initialAlert.version,
    gps: initialAlert.gps,
    timestamp: initialAlert.timestamp,
    updatedAt: initialAlert.updatedAt,
  };

  if (
    initialWorker.supervisorId?._id &&
    initialAlert.supervisorId &&
    String(initialWorker.supervisorId._id) === String(initialAlert.supervisorId)
  ) {
    emitToAuthorizedSupervisor(initialWorker.supervisorId._id, initialWorker._id, 'alert:new', socketPayload);
  }
  emitToWorker(initialWorker._id, 'alert:new', socketPayload);

  await Alert.findOneAndUpdate(
    { _id: alertId, deliveryStatus: 'PENDING' },
    { $set: { deliveryStatus: 'EMITTED', emittedAt: new Date() } }
  );

  let attempts = 0;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    // Recheck durable alert state and current assignment before every push attempt
    const freshAlert = await Alert.findById(alertId);
    if (!freshAlert || freshAlert.status === 'CANCELLED' || freshAlert.status === 'RESOLVED') {
      await Alert.findByIdAndUpdate(alertId, {
        deliveryStatus: 'SKIPPED',
        lastDeliveryError: 'Alert terminal before notification delivery',
      });
      return { status: 'SKIPPED', attempts };
    }

    const freshWorker = await Worker.findById(freshAlert.workerId).populate('supervisorId');
    const assignedSupervisor = freshWorker && freshWorker.supervisorId;
    if (
      !assignedSupervisor ||
      !freshAlert.supervisorId ||
      String(assignedSupervisor._id) !== String(freshAlert.supervisorId) ||
      !assignedSupervisor.fcmToken
    ) {
      await Alert.findByIdAndUpdate(alertId, {
        deliveryStatus: 'SKIPPED',
      });
      return { status: 'SKIPPED', attempts };
    }

    attempts = attempt;
    incrementCounter('notificationAttempts');
    if (attempt > 1) {
      incrementCounter('retried');
    }
    const result = await sendAlertNotification(assignedSupervisor.fcmToken, {
      workerName: freshWorker.name,
      workerId: String(freshWorker._id),
      type: freshAlert.type,
      gps: freshAlert.gps,
      alertId: freshAlert._id,
      site: freshWorker.site,
      timestamp: freshAlert.timestamp,
    });

    if (result && result.ok) {
      if (attempt > 1) {
        incrementCounter('recovered');
      }
      await Alert.findByIdAndUpdate(alertId, {
        $set: { deliveryStatus: 'DELIVERED', deliveryAttempts: attempts },
        $unset: { lastDeliveryError: 1 },
      });
      return { status: 'DELIVERED', attempts };
    }

    if (result && result.skipped) {
      await Alert.findByIdAndUpdate(alertId, {
        $set: { deliveryStatus: 'SKIPPED', deliveryAttempts: attempts },
      });
      return { status: 'SKIPPED', attempts };
    }

    incrementCounter('notificationFailures');
    lastError = (result && result.error) || 'Notification delivery failed';
    await Alert.findByIdAndUpdate(alertId, {
      $set: { deliveryAttempts: attempts, lastDeliveryError: lastError },
    });

    if (attempt < maxAttempts && retryBaseMs > 0) {
      await sleep(retryBaseMs * attempt);
    }
  }

  incrementCounter('failed');
  await Alert.findByIdAndUpdate(alertId, {
    $set: {
      deliveryStatus: 'FAILED',
      deliveryAttempts: attempts,
      lastDeliveryError: lastError || 'Exhausted notification retries',
    },
  });
  return { status: 'FAILED', attempts, error: lastError };
}

/**
 * Atomically claim an eventId scoped to (workerId, scope, eventId).
 * Returns { claimed: true, receipt } or { claimed: false, receipt }.
 */
async function claimIdempotencyReceipt({ workerId, scope, eventId }) {
  try {
    const receipt = await EventReceipt.create({
      workerId,
      scope,
      eventId,
      status: 'IN_PROGRESS',
    });
    return { claimed: true, receipt };
  } catch (err) {
    if (err && err.code === 11000) {
      const existing = await waitForCompletedReceipt({ workerId, scope, eventId });
      return { claimed: false, receipt: existing };
    }
    throw err;
  }
}

async function waitForCompletedReceipt({ workerId, scope, eventId }) {
  for (let i = 0; i < 25; i += 1) {
    const doc = await EventReceipt.findOne({ workerId, scope, eventId });
    if (!doc || doc.status === 'COMPLETED') {
      return doc;
    }
    await sleep(20);
  }
  return EventReceipt.findOne({ workerId, scope, eventId });
}

async function completeIdempotencyReceipt(receiptId, responsePayload, alertId) {
  await EventReceipt.findByIdAndUpdate(receiptId, {
    $set: {
      status: 'COMPLETED',
      responsePayload,
      ...(alertId ? { alertId } : {}),
    },
  });
}

async function releaseIdempotencyReceipt(receiptId) {
  if (!receiptId) return;
  await EventReceipt.deleteOne({ _id: receiptId, status: 'IN_PROGRESS' });
}

/**
 * Recover recent non-terminal alerts that remained PENDING or EMITTED
 * across a backend restart (rechecks status & supervisor assignment before sending).
 */
async function recoverPendingAlertDeliveries(options = {}) {
  const { maxAttempts } = getRetryConfig(options);
  const windowMs = Number.isFinite(options.windowMs) ? options.windowMs : 15 * 60 * 1000;
  const cutoff = new Date(Date.now() - windowMs);

  const pendingAlerts = await Alert.find({
    status: { $in: ['SENT', 'ACKNOWLEDGED'] },
    deliveryStatus: { $in: ['PENDING', 'EMITTED'] },
    deliveryAttempts: { $lt: maxAttempts },
    timestamp: { $gte: cutoff },
  })
    .sort({ timestamp: 1 })
    .limit(50)
    .select('_id');

  const results = [];
  for (const item of pendingAlerts) {
    results.push(await deliverAlertWithRetry(item._id, options));
  }
  return results;
}

module.exports = {
  deliverAlertWithRetry,
  recoverPendingAlertDeliveries,
  claimIdempotencyReceipt,
  completeIdempotencyReceipt,
  releaseIdempotencyReceipt,
};
