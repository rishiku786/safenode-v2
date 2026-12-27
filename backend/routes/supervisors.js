// ============================================================
// SafeNode — Supervisors Routes
// ============================================================
const express = require('express');
const router  = express.Router();
const { Supervisor, Worker } = require('../models');
const { verifyToken } = require('../middleware/auth');
const { requireRole, isValidObjectId } = require('../middleware/authorize');
const { syncAssignmentChange } = require('../services/socket');

router.get('/me', verifyToken, requireRole('supervisor'), async (req, res) => {
  try {
    const sup = await Supervisor.findById(req.user.id).select('-password');
    if (!sup) return res.status(404).json({ error: 'Supervisor not found' });
    return res.json(sup);
  } catch {
    return res.status(500).json({ error: 'Server error fetching supervisor profile' });
  }
});

router.put('/fcm-token', verifyToken, requireRole('supervisor'), async (req, res) => {
  try {
    const { token } = req.body || {};
    if (typeof token !== 'string' || !token.trim()) {
      return res.status(400).json({ error: 'Valid FCM token is required' });
    }

    const updated = await Supervisor.findByIdAndUpdate(
      req.user.id,
      { fcmToken: token.trim() },
      { new: true }
    );
    if (!updated) return res.status(404).json({ error: 'Supervisor not found' });

    return res.json({ updated: true });
  } catch {
    return res.status(500).json({ error: 'Server error updating FCM token' });
  }
});

// Approve a worker's pending link or reassignment request (one supervisor per worker)
router.patch('/workers/:workerId/approve-link', verifyToken, requireRole('supervisor'), async (req, res) => {
  try {
    const { workerId } = req.params;
    if (!isValidObjectId(workerId)) {
      return res.status(400).json({ error: 'Invalid workerId' });
    }

    const existing = await Worker.findById(workerId).select('supervisorId pendingSupervisorId');
    if (!existing) {
      return res.status(404).json({ error: 'Worker not found' });
    }

    if (!existing.pendingSupervisorId || String(existing.pendingSupervisorId) !== String(req.user.id)) {
      return res.status(403).json({ error: 'No pending link request for this supervisor' });
    }

    const previousSupervisorId = existing.supervisorId ? String(existing.supervisorId) : null;

    const updated = await Worker.findOneAndUpdate(
      { _id: workerId, pendingSupervisorId: req.user.id },
      {
        $set: { supervisorId: req.user.id, linkStatus: 'LINKED' },
        $unset: { pendingSupervisorId: 1 },
      },
      { new: true }
    ).select('-password');

    if (!updated) {
      return res.status(409).json({ error: 'Link request state changed' });
    }

    syncAssignmentChange({
      previousSupervisorId,
      newSupervisorId: req.user.id,
      workerId: updated._id,
    });

    return res.json({
      linked: true,
      workerId: updated._id,
      supervisorId: updated.supervisorId,
      previousSupervisorId,
    });
  } catch {
    return res.status(500).json({ error: 'Server error approving worker link' });
  }
});

// Unlink a currently assigned worker
router.delete('/workers/:workerId', verifyToken, requireRole('supervisor'), async (req, res) => {
  try {
    const { workerId } = req.params;
    if (!isValidObjectId(workerId)) {
      return res.status(400).json({ error: 'Invalid workerId' });
    }

    const existing = await Worker.findById(workerId).select('supervisorId');
    if (!existing) {
      return res.status(404).json({ error: 'Worker not found' });
    }

    if (!existing.supervisorId || String(existing.supervisorId) !== String(req.user.id)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    await Worker.findByIdAndUpdate(workerId, {
      $unset: { supervisorId: 1, pendingSupervisorId: 1 },
      $set: { linkStatus: 'UNLINKED' },
    });

    syncAssignmentChange({
      previousSupervisorId: req.user.id,
      newSupervisorId: null,
      workerId,
    });

    return res.json({ unlinked: true, workerId });
  } catch {
    return res.status(500).json({ error: 'Server error unlinking worker' });
  }
});

module.exports = router;
