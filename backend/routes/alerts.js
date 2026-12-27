// ============================================================
// SafeNode — Alerts Routes
// ============================================================
const express = require('express');
const mongoose = require('mongoose');
const router  = express.Router();
const { Alert, Worker } = require('../models');
const { verifyToken } = require('../middleware/auth');
const {
  requireRole,
  getAuthorizedAlertForActor,
  validateGps,
  validateEventId,
  parseBoundedInt,
  isValidObjectId,
} = require('../middleware/authorize');
const { emitToAuthorizedSupervisor, emitToWorker } = require('../services/socket');
const { incrementCounter } = require('../services/metrics');
const {
  deliverAlertWithRetry,
  claimIdempotencyReceipt,
  completeIdempotencyReceipt,
  releaseIdempotencyReceipt,
} = require('../services/alertDelivery');

function getCancelWindowMs() {
  const configured = Number(process.env.ALERT_CANCEL_WINDOW_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : 60000;
}

async function buildAuthorizedAlertScope(user) {
  if (user.role === 'supervisor') {
    const assignedWorkers = await Worker.find({ supervisorId: user.id }).select('_id');
    const assignedIds = assignedWorkers.map(w => w._id);
    return { supervisorId: user.id, workerId: { $in: assignedIds } };
  }
  return { workerId: user.id };
}

// Get all alerts within authorized assignment
// Preserves array response by default; returns { data, pagination } when page is requested.
router.get('/', verifyToken, requireRole('supervisor', 'worker'), async (req, res) => {
  try {
    const parsedLimit = parseBoundedInt(req.query.limit, 50, 200);
    if (parsedLimit.error) {
      return res.status(400).json({ error: parsedLimit.error });
    }

    let parsedPage = null;
    if (req.query.page !== undefined && req.query.page !== '') {
      const pageRes = parseBoundedInt(req.query.page, 1, 10000);
      if (pageRes.error) {
        return res.status(400).json({ error: 'page must be a positive integer' });
      }
      parsedPage = pageRes.value;
    }

    const filter = await buildAuthorizedAlertScope(req.user);

    const statusParam = req.query.status;
    if (statusParam !== undefined && statusParam !== '') {
      if (statusParam === 'unresolved') {
        filter.status = { $in: ['SENT', 'ACKNOWLEDGED'] };
      } else {
        const validStatuses = ['SENT', 'ACKNOWLEDGED', 'RESOLVED', 'CANCELLED'];
        const requested = String(statusParam).split(',').map(s => s.trim()).filter(Boolean);
        if (requested.length === 0 || requested.some(s => !validStatuses.includes(s))) {
          return res.status(400).json({ error: 'Invalid status filter' });
        }
        filter.status = requested.length === 1 ? requested[0] : { $in: requested };
      }
    }

    const limit = parsedLimit.value;

    if (parsedPage !== null) {
      const skip = (parsedPage - 1) * limit;
      const [alerts, total] = await Promise.all([
        Alert.find(filter)
          .populate('workerId', 'name employeeId site')
          .sort({ timestamp: -1 })
          .skip(skip)
          .limit(limit),
        Alert.countDocuments(filter),
      ]);
      const totalPages = Math.max(1, Math.ceil(total / limit));
      return res.json({
        data: alerts,
        pagination: {
          page: parsedPage,
          limit,
          total,
          totalPages,
          hasMore: parsedPage < totalPages,
        },
      });
    }

    const alerts = await Alert.find(filter)
      .populate('workerId', 'name employeeId site')
      .sort({ timestamp: -1 })
      .limit(limit);

    return res.json(alerts);
  } catch {
    return res.status(500).json({ error: 'Server error fetching alerts' });
  }
});

// Reconcile missed updates after reconnect (stable cursor ordering over updatedAt + _id)
router.get('/sync', verifyToken, requireRole('supervisor', 'worker'), async (req, res) => {
  try {
    const { since, afterId } = req.query;
    const parsedLimit = parseBoundedInt(req.query.limit, 100, 200);
    if (parsedLimit.error) {
      return res.status(400).json({ error: parsedLimit.error });
    }

    let sinceDate = null;
    if (since !== undefined && since !== '') {
      sinceDate = new Date(since);
      if (Number.isNaN(sinceDate.getTime())) {
        return res.status(400).json({ error: 'Invalid since timestamp' });
      }
    }

    if (afterId !== undefined && afterId !== '' && !isValidObjectId(String(afterId))) {
      return res.status(400).json({ error: 'Invalid afterId' });
    }

    const baseFilter = await buildAuthorizedAlertScope(req.user);
    const queryFilter = { ...baseFilter };

    if (sinceDate) {
      if (afterId) {
        queryFilter.$or = [
          { updatedAt: { $gt: sinceDate } },
          { updatedAt: sinceDate, _id: { $gt: new mongoose.Types.ObjectId(String(afterId)) } },
        ];
      } else {
        queryFilter.updatedAt = { $gte: sinceDate };
      }
    }

    const alerts = await Alert.find(queryFilter)
      .populate('workerId', 'name employeeId site')
      .sort({ updatedAt: 1, _id: 1 })
      .limit(parsedLimit.value);

    const last = alerts.length > 0 ? alerts[alerts.length - 1] : null;
    if (sinceDate && alerts.length > 0) {
      incrementCounter('recovered', alerts.length);
    }

    return res.json({
      alerts,
      cursor: {
        since: last ? last.updatedAt : (sinceDate || null),
        afterId: last ? last._id : (afterId || null),
      },
      serverTime: new Date().toISOString(),
    });
  } catch {
    return res.status(500).json({ error: 'Server error syncing alerts' });
  }
});

// Acknowledge alert (assigned supervisor only)
router.patch('/:id/acknowledge', verifyToken, requireRole('supervisor'), async (req, res) => {
  try {
    const authz = await getAuthorizedAlertForActor(req.params.id, req.user);
    if (authz.error) {
      return res.status(authz.status).json({ error: authz.error });
    }

    const now = new Date();
    const alert = await Alert.findOneAndUpdate(
      { _id: req.params.id, status: 'SENT' },
      { $set: { status: 'ACKNOWLEDGED', acknowledgedAt: now, updatedAt: now }, $inc: { version: 1 } },
      { new: true }
    );
    if (!alert) {
      return res.status(409).json({ error: 'Alert cannot be acknowledged in current status' });
    }

    const payload = {
      alertId: String(alert._id),
      workerId: String(alert.workerId),
      status: alert.status,
      version: alert.version,
      acknowledgedAt: alert.acknowledgedAt,
      updatedAt: alert.updatedAt,
    };
    emitToAuthorizedSupervisor(req.user.id, alert.workerId, 'alert:updated', payload);
    emitToWorker(alert.workerId, 'alert:updated', payload);

    return res.json(alert);
  } catch {
    return res.status(500).json({ error: 'Server error acknowledging alert' });
  }
});

// Mark alert viewed by assigned supervisor (observability without mutating lifecycle status)
router.patch('/:id/view', verifyToken, requireRole('supervisor'), async (req, res) => {
  try {
    const authz = await getAuthorizedAlertForActor(req.params.id, req.user);
    if (authz.error) {
      return res.status(authz.status).json({ error: authz.error });
    }

    const now = new Date();
    const alert = await Alert.findByIdAndUpdate(
      req.params.id,
      {
        $set: { viewedAt: authz.alert.viewedAt || now, updatedAt: now },
        $inc: { version: 1 },
      },
      { new: true }
    );

    const payload = {
      alertId: String(alert._id),
      workerId: String(alert.workerId),
      status: alert.status,
      version: alert.version,
      viewedAt: alert.viewedAt,
      updatedAt: alert.updatedAt,
    };
    emitToAuthorizedSupervisor(req.user.id, alert.workerId, 'alert:updated', payload);
    emitToWorker(alert.workerId, 'alert:updated', payload);

    return res.json(alert);
  } catch {
    return res.status(500).json({ error: 'Server error marking alert viewed' });
  }
});

// Resolve alert (assigned supervisor only)
router.patch('/:id/resolve', verifyToken, requireRole('supervisor'), async (req, res) => {
  try {
    const { notes } = req.body || {};
    if (notes !== undefined && notes !== null && (typeof notes !== 'string' || notes.length > 500)) {
      return res.status(400).json({ error: 'notes must be a string up to 500 characters' });
    }

    const authz = await getAuthorizedAlertForActor(req.params.id, req.user);
    if (authz.error) {
      return res.status(authz.status).json({ error: authz.error });
    }

    const now = new Date();
    const alert = await Alert.findOneAndUpdate(
      { _id: req.params.id, status: { $in: ['SENT', 'ACKNOWLEDGED'] } },
      { $set: { status: 'RESOLVED', resolvedAt: now, updatedAt: now, notes }, $inc: { version: 1 } },
      { new: true }
    );
    if (!alert) {
      return res.status(409).json({ error: 'Alert cannot be resolved in current status' });
    }

    const payload = {
      alertId: String(alert._id),
      workerId: String(alert.workerId),
      status: alert.status,
      version: alert.version,
      resolvedAt: alert.resolvedAt,
      updatedAt: alert.updatedAt,
    };
    emitToAuthorizedSupervisor(req.user.id, alert.workerId, 'alert:updated', payload);
    emitToWorker(alert.workerId, 'alert:updated', payload);

    return res.json(alert);
  } catch {
    return res.status(500).json({ error: 'Server error resolving alert' });
  }
});

// False-alert cancellation (owning worker only, within window, while SENT)
router.patch('/:id/cancel', verifyToken, requireRole('worker'), async (req, res) => {
  try {
    const { reason } = req.body || {};
    if (reason !== undefined && reason !== null && (typeof reason !== 'string' || reason.length > 300)) {
      return res.status(400).json({ error: 'reason must be a string up to 300 characters' });
    }

    const authz = await getAuthorizedAlertForActor(req.params.id, req.user);
    if (authz.error) {
      return res.status(authz.status).json({ error: authz.error });
    }

    const elapsedMs = Date.now() - new Date(authz.alert.timestamp).getTime();
    if (elapsedMs > getCancelWindowMs()) {
      return res.status(409).json({ error: 'Cancellation window expired' });
    }

    const now = new Date();
    const alert = await Alert.findOneAndUpdate(
      { _id: req.params.id, workerId: req.user.id, status: 'SENT' },
      {
        $set: { status: 'CANCELLED', cancelledAt: now, updatedAt: now, cancelReason: reason },
        $inc: { version: 1 },
      },
      { new: true }
    );
    if (!alert) {
      return res.status(409).json({ error: 'Alert cannot be cancelled in current status' });
    }

    const worker = await Worker.findById(req.user.id).select('supervisorId');
    const payload = {
      alertId: String(alert._id),
      workerId: String(alert.workerId),
      status: alert.status,
      version: alert.version,
      cancelledAt: alert.cancelledAt,
      updatedAt: alert.updatedAt,
    };
    if (worker && worker.supervisorId) {
      emitToAuthorizedSupervisor(worker.supervisorId, alert.workerId, 'alert:updated', payload);
    }
    emitToWorker(alert.workerId, 'alert:updated', payload);

    return res.json(alert);
  } catch {
    return res.status(500).json({ error: 'Server error cancelling alert' });
  }
});

// Manual SOS trigger from worker (supports optional idempotent eventId)
router.post('/sos', verifyToken, requireRole('worker'), async (req, res) => {
  let claimedReceiptId = null;
  let receiptCompleted = false;

  try {
    const { gps, eventId } = req.body || {};
    const gpsError = validateGps(gps);
    if (gpsError) {
      return res.status(400).json({ error: gpsError });
    }
    const eventErr = validateEventId(eventId);
    if (eventErr) {
      return res.status(400).json({ error: eventErr });
    }

    const worker = await Worker.findById(req.user.id).populate('supervisorId');
    if (!worker) {
      return res.status(404).json({ error: 'Worker not found' });
    }

    if (eventId) {
      const claim = await claimIdempotencyReceipt({
        workerId: req.user.id,
        scope: 'sos',
        eventId,
      });
      if (!claim.claimed) {
        incrementCounter('duplicate');
        if (claim.receipt && claim.receipt.status === 'COMPLETED' && claim.receipt.responsePayload) {
          return res.status(200).json({ ...claim.receipt.responsePayload, duplicate: true });
        }
        return res.status(409).json({ error: 'Duplicate SOS event currently in progress' });
      }
      claimedReceiptId = claim.receipt._id;
    }

    incrementCounter('accepted');

    const now = new Date();
    // Persist durable Alert BEFORE delivery
    const alert = await Alert.create({
      workerId: req.user.id,
      supervisorId: worker.supervisorId?._id,
      ...(eventId ? { eventId: `sos:${eventId}` } : {}),
      type: 'MANUAL_SOS',
      status: 'SENT',
      version: 1,
      deliveryStatus: 'PENDING',
      gps,
      timestamp: now,
      updatedAt: now,
    });
    incrementCounter('alertsCreated');

    await deliverAlertWithRetry(alert._id);

    const freshAlert = await Alert.findById(alert._id);
    const responseObj = freshAlert ? freshAlert.toObject() : alert.toObject();

    if (claimedReceiptId) {
      await completeIdempotencyReceipt(claimedReceiptId, responseObj, alert._id);
      receiptCompleted = true;
    }

    return res.status(201).json(responseObj);
  } catch {
    if (claimedReceiptId && !receiptCompleted) {
      await releaseIdempotencyReceipt(claimedReceiptId).catch(() => {});
    }
    return res.status(500).json({ error: 'Server error creating SOS alert' });
  }
});

module.exports = router;
