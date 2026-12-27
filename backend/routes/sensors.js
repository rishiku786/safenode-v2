// ============================================================
// SafeNode — Sensor Data Route
// POST /api/sensors/data   — receive & analyze sensor readings
// ============================================================

const express = require('express');
const router  = express.Router();
const { SensorData, Alert, Worker } = require('../models');
const { detectEvents } = require('../ai/detectionEngine');
const { emitToAuthorizedSupervisor } = require('../services/socket');
const { incrementCounter } = require('../services/metrics');
const {
  deliverAlertWithRetry,
  claimIdempotencyReceipt,
  completeIdempotencyReceipt,
  releaseIdempotencyReceipt,
} = require('../services/alertDelivery');
const { verifyToken } = require('../middleware/auth');
const {
  requireRole,
  getAuthorizedWorkerForActor,
  validateSensorReading,
  parseBoundedInt,
} = require('../middleware/authorize');

/**
 * POST /api/sensors/data
 * Body: { accel: {x,y,z}, gyro: {x,y,z}, gps: {lat,lng,accuracy}, timestamp, eventId? }
 */
router.post('/data', verifyToken, requireRole('worker'), async (req, res) => {
  let claimedReceiptId = null;
  let receiptCompleted = false;

  try {
    const workerId = req.user.id;
    const validationError = validateSensorReading(req.body);
    if (validationError) {
      return res.status(400).json({ error: validationError });
    }

    const { accel, gyro, gps, timestamp, eventId } = req.body;
    const worker = await Worker.findById(workerId).populate('supervisorId');
    if (!worker) {
      return res.status(404).json({ error: 'Worker not found' });
    }

    if (eventId) {
      const claim = await claimIdempotencyReceipt({ workerId, scope: 'sensor', eventId });
      if (!claim.claimed) {
        incrementCounter('duplicate');
        if (claim.receipt && claim.receipt.status === 'COMPLETED' && claim.receipt.responsePayload) {
          return res.status(200).json({ ...claim.receipt.responsePayload, duplicate: true });
        }
        return res.status(409).json({ error: 'Duplicate event currently in progress' });
      }
      claimedReceiptId = claim.receipt._id;
    }

    incrementCounter('accepted');

    // ── Compute magnitude ─────────────────────────────────────
    const mag = Math.sqrt(accel.x ** 2 + accel.y ** 2 + accel.z ** 2);

    // ── Run AI detection ──────────────────────────────────────
    const detection = detectEvents(workerId, { accel, gyro, gps, timestamp });

    // ── Save sensor record ────────────────────────────────────
    const readingTime = timestamp ? new Date(timestamp) : new Date();
    const record = await SensorData.create({
      workerId,
      timestamp: readingTime,
      accel: { ...accel, magnitude: mag },
      gyro,
      gps,
      isFall:     detection.isFall,
      isInactive: detection.isInactive
    });
    incrementCounter('sensorReadingsProcessed');

    // ── Update worker lastSeen ────────────────────────────────
    await Worker.findByIdAndUpdate(workerId, { lastSeen: new Date() });

    // Emit live reading strictly to currently assigned supervisor room
    if (worker.supervisorId?._id) {
      emitToAuthorizedSupervisor(worker.supervisorId._id, workerId, 'sensor:reading', {
        workerId: String(workerId),
        timestamp: record.timestamp,
        accelMagnitude: mag,
        isFall: detection.isFall,
        isInactive: detection.isInactive,
      });
    }

    // ── Generate alert if event detected ─────────────────────
    if (detection.isFall || detection.isInactive) {
      const alertType = detection.isFall ? 'FALL_DETECTED' : 'INACTIVITY_DETECTED';

      // Prevent duplicate alerts (check if same non-cancelled type alert < 5 min ago)
      const recentAlert = await Alert.findOne({
        workerId,
        type: alertType,
        status: { $ne: 'CANCELLED' },
        timestamp: { $gte: new Date(Date.now() - 5 * 60 * 1000) }
      });

      if (!recentAlert) {
        const now = new Date();
        // Persist durable Alert BEFORE attempting Socket.IO / FCM delivery
        const alert = await Alert.create({
          workerId,
          supervisorId: worker.supervisorId?._id,
          ...(eventId ? { eventId: `sensor:${eventId}` } : {}),
          type: alertType,
          status: 'SENT',
          version: 1,
          deliveryStatus: 'PENDING',
          gps: gps ? { lat: gps.lat, lng: gps.lng } : undefined,
          timestamp: now,
          updatedAt: now,
        });
        incrementCounter('alertsCreated');

        await deliverAlertWithRetry(alert._id);

        const responsePayload = {
          saved: true,
          alertTriggered: true,
          alertId: alert._id,
          detection
        };
        if (claimedReceiptId) {
          await completeIdempotencyReceipt(claimedReceiptId, responsePayload, alert._id);
          receiptCompleted = true;
        }
        return res.json(responsePayload);
      }
    }

    const responsePayload = { saved: true, alertTriggered: false, detection };
    if (claimedReceiptId) {
      await completeIdempotencyReceipt(claimedReceiptId, responsePayload);
      receiptCompleted = true;
    }
    return res.json(responsePayload);
  } catch (err) {
    if (claimedReceiptId && !receiptCompleted) {
      await releaseIdempotencyReceipt(claimedReceiptId).catch(() => {});
    }
    console.error('Sensor route error:', err.message);
    return res.status(500).json({ error: 'Server error processing sensor data' });
  }
});

/**
 * POST /api/sensors/batch
 * Send multiple readings at once (for background sync when offline)
 */
router.post('/batch', verifyToken, requireRole('worker'), async (req, res) => {
  try {
    const workerId = req.user.id;
    const { readings } = req.body || {};

    if (!Array.isArray(readings) || readings.length === 0) {
      return res.status(400).json({ error: 'readings must be a non-empty array' });
    }
    if (readings.length > 500) {
      return res.status(400).json({ error: 'readings batch exceeds maximum size of 500' });
    }

    for (let i = 0; i < readings.length; i += 1) {
      const errMsg = validateSensorReading(readings[i]);
      if (errMsg) {
        return res.status(400).json({ error: `readings[${i}]: ${errMsg}` });
      }
    }

    const worker = await Worker.findById(workerId).populate('supervisorId');
    if (!worker) {
      return res.status(404).json({ error: 'Worker not found' });
    }

    let processed = 0;
    let alertsTriggered = 0;
    let duplicatesSkipped = 0;

    for (const reading of readings) {
      let claimedReceiptId = null;
      let receiptCompleted = false;

      if (reading.eventId) {
        const claim = await claimIdempotencyReceipt({
          workerId,
          scope: 'sensor',
          eventId: reading.eventId,
        });
        if (!claim.claimed) {
          incrementCounter('duplicate');
          duplicatesSkipped += 1;
          continue;
        }
        claimedReceiptId = claim.receipt._id;
      }

      incrementCounter('accepted');

      try {
        const detection = detectEvents(workerId, reading);
        const mag = Math.sqrt(reading.accel.x ** 2 + reading.accel.y ** 2 + reading.accel.z ** 2);

        await SensorData.create({
          workerId,
          timestamp: reading.timestamp ? new Date(reading.timestamp) : new Date(),
          accel: { ...reading.accel, magnitude: mag },
          gyro: reading.gyro,
          gps: reading.gps,
          isFall: detection.isFall,
          isInactive: detection.isInactive
        });
        incrementCounter('sensorReadingsProcessed');

        let createdAlertId = null;
        if (detection.isFall || detection.isInactive) {
          const alertType = detection.isFall ? 'FALL_DETECTED' : 'INACTIVITY_DETECTED';
          const recentAlert = await Alert.findOne({
            workerId,
            type: alertType,
            status: { $ne: 'CANCELLED' },
            timestamp: { $gte: new Date(Date.now() - 5 * 60 * 1000) }
          });

          if (!recentAlert) {
            const now = new Date();
            const alert = await Alert.create({
              workerId,
              supervisorId: worker.supervisorId?._id,
              ...(reading.eventId ? { eventId: `sensor:${reading.eventId}` } : {}),
              type: alertType,
              status: 'SENT',
              version: 1,
              deliveryStatus: 'PENDING',
              gps: reading.gps ? { lat: reading.gps.lat, lng: reading.gps.lng } : undefined,
              timestamp: now,
              updatedAt: now,
            });
            incrementCounter('alertsCreated');
            createdAlertId = alert._id;
            await deliverAlertWithRetry(alert._id);
            alertsTriggered += 1;
          }
        }

        if (claimedReceiptId) {
          await completeIdempotencyReceipt(
            claimedReceiptId,
            { saved: true, alertTriggered: Boolean(createdAlertId), alertId: createdAlertId, detection },
            createdAlertId
          );
          receiptCompleted = true;
        }
        processed += 1;
      } catch (err) {
        if (claimedReceiptId && !receiptCompleted) {
          await releaseIdempotencyReceipt(claimedReceiptId).catch(() => {});
        }
        throw err;
      }
    }

    await Worker.findByIdAndUpdate(workerId, { lastSeen: new Date() });

    return res.json({
      processed,
      alertsTriggered,
      ...(duplicatesSkipped > 0 ? { duplicatesSkipped } : {}),
    });
  } catch {
    return res.status(500).json({ error: 'Server error processing batch sensor data' });
  }
});

/**
 * GET /api/sensors/history/:workerId
 * Authorized supervisor or own worker route — get last N readings for a worker
 * Preserves array response by default; returns { data, pagination } when page is requested.
 */
router.get('/history/:workerId', verifyToken, requireRole('supervisor', 'worker'), async (req, res) => {
  try {
    const parsedLimit = parseBoundedInt(req.query.limit, 100, 500);
    if (parsedLimit.error) {
      return res.status(400).json({ error: parsedLimit.error });
    }

    let beforeDate = null;
    if (req.query.before !== undefined && req.query.before !== '') {
      beforeDate = new Date(req.query.before);
      if (Number.isNaN(beforeDate.getTime())) {
        return res.status(400).json({ error: 'Invalid before timestamp' });
      }
    }

    let parsedPage = null;
    if (req.query.page !== undefined && req.query.page !== '') {
      const pageRes = parseBoundedInt(req.query.page, 1, 10000);
      if (pageRes.error) {
        return res.status(400).json({ error: 'page must be a positive integer' });
      }
      parsedPage = pageRes.value;
    }

    const authz = await getAuthorizedWorkerForActor(req.params.workerId, req.user);
    if (authz.error) {
      return res.status(authz.status).json({ error: authz.error });
    }

    const query = { workerId: req.params.workerId };
    if (beforeDate) {
      query.timestamp = { $lt: beforeDate };
    }

    const limit = parsedLimit.value;

    if (parsedPage !== null) {
      const skip = (parsedPage - 1) * limit;
      const [data, total] = await Promise.all([
        SensorData.find(query)
          .sort({ timestamp: -1 })
          .skip(skip)
          .limit(limit)
          .select('timestamp accel.magnitude gps isFall isInactive'),
        SensorData.countDocuments(query),
      ]);
      const totalPages = Math.max(1, Math.ceil(total / limit));
      return res.json({
        data,
        pagination: {
          page: parsedPage,
          limit,
          total,
          totalPages,
          hasMore: parsedPage < totalPages,
        },
      });
    }

    const data = await SensorData.find(query)
      .sort({ timestamp: -1 })
      .limit(limit)
      .select('timestamp accel.magnitude gps isFall isInactive');

    return res.json(data);
  } catch {
    return res.status(500).json({ error: 'Server error fetching sensor history' });
  }
});

module.exports = router;
