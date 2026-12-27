// ============================================================
// SafeNode — Workers Routes
// ============================================================
const express = require('express');
const router  = express.Router();
const { Worker, Supervisor } = require('../models');
const { verifyToken } = require('../middleware/auth');
const { requireRole, isValidObjectId } = require('../middleware/authorize');

// Update FCM token (for push notifications)
router.put('/fcm-token', verifyToken, requireRole('worker'), async (req, res) => {
  try {
    const { token } = req.body || {};
    if (typeof token !== 'string' || !token.trim()) {
      return res.status(400).json({ error: 'Valid FCM token is required' });
    }

    const updated = await Worker.findByIdAndUpdate(
      req.user.id,
      { fcmToken: token.trim() },
      { new: true }
    );
    if (!updated) return res.status(404).json({ error: 'Worker not found' });

    return res.json({ updated: true });
  } catch {
    return res.status(500).json({ error: 'Server error updating FCM token' });
  }
});

// Get worker profile
router.get('/me', verifyToken, requireRole('worker'), async (req, res) => {
  try {
    const worker = await Worker.findById(req.user.id)
      .select('-password')
      .populate('supervisorId', 'name email phone');
    if (!worker) return res.status(404).json({ error: 'Worker not found' });
    return res.json(worker);
  } catch {
    return res.status(500).json({ error: 'Server error fetching worker profile' });
  }
});

// Worker initiates link / reassignment request to a target supervisor
router.post('/link-request', verifyToken, requireRole('worker'), async (req, res) => {
  try {
    const { supervisorId } = req.body || {};
    if (!isValidObjectId(String(supervisorId || ''))) {
      return res.status(400).json({ error: 'Invalid supervisorId' });
    }

    const supervisor = await Supervisor.findById(supervisorId).select('_id');
    if (!supervisor) {
      return res.status(404).json({ error: 'Supervisor not found' });
    }

    const worker = await Worker.findByIdAndUpdate(
      req.user.id,
      { pendingSupervisorId: supervisor._id, linkStatus: 'PENDING' },
      { new: true }
    ).select('-password');
    if (!worker) return res.status(404).json({ error: 'Worker not found' });

    return res.json({
      requested: true,
      pendingSupervisorId: worker.pendingSupervisorId,
      linkStatus: worker.linkStatus,
    });
  } catch {
    return res.status(500).json({ error: 'Server error requesting supervisor link' });
  }
});

// List workers for a supervisor
router.get('/', verifyToken, requireRole('supervisor'), async (req, res) => {
  try {
    const workers = await Worker.find({ supervisorId: req.user.id }).select('-password');
    return res.json(workers);
  } catch {
    return res.status(500).json({ error: 'Server error listing workers' });
  }
});

module.exports = router;
