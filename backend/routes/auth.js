// ============================================================
// SafeNode — Auth Routes
// ============================================================
const express = require('express');
const bcrypt  = require('bcryptjs');
const jwt     = require('jsonwebtoken');
const { Worker, Supervisor } = require('../models');
const { getJwtSecret } = require('../middleware/auth');
const { isValidObjectId } = require('../middleware/authorize');

const router = express.Router();

function isNonEmptyString(val) {
  return typeof val === 'string' && val.trim().length > 0;
}

// ── Worker Login ─────────────────────────────────────────────
router.post('/worker/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!isNonEmptyString(email) || !isNonEmptyString(password)) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const worker = await Worker.findOne({ email: email.trim() });
    if (!worker || !(await bcrypt.compare(password, worker.password))) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = jwt.sign({ id: worker._id, role: 'worker' }, getJwtSecret(), { expiresIn: '7d' });
    return res.json({ token, worker: { id: worker._id, name: worker.name, site: worker.site } });
  } catch {
    return res.status(500).json({ error: 'Server error during worker login' });
  }
});

// ── Worker Register ──────────────────────────────────────────
router.post('/worker/register', async (req, res) => {
  try {
    const { name, employeeId, email, phone, password, site, supervisorId } = req.body || {};
    if (
      !isNonEmptyString(name) ||
      !isNonEmptyString(employeeId) ||
      !isNonEmptyString(email) ||
      !isNonEmptyString(phone) ||
      !isNonEmptyString(password) ||
      !isNonEmptyString(site)
    ) {
      return res.status(400).json({ error: 'Missing required worker registration fields' });
    }

    let resolvedSupervisorId;
    let linkStatus = 'UNLINKED';
    if (supervisorId !== undefined && supervisorId !== null && supervisorId !== '') {
      if (!isValidObjectId(String(supervisorId))) {
        return res.status(400).json({ error: 'Invalid supervisorId' });
      }
      const supExists = await Supervisor.exists({ _id: supervisorId });
      if (!supExists) {
        return res.status(404).json({ error: 'Supervisor not found' });
      }
      resolvedSupervisorId = supervisorId;
      linkStatus = 'LINKED';
    }

    const hash = await bcrypt.hash(password, 10);
    const worker = await Worker.create({
      name: name.trim(),
      employeeId: employeeId.trim(),
      email: email.trim(),
      phone: phone.trim(),
      password: hash,
      site: site.trim(),
      supervisorId: resolvedSupervisorId,
      linkStatus,
    });
    return res.status(201).json({ id: worker._id, name: worker.name });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ error: 'Account already exists' });
    }
    return res.status(500).json({ error: 'Server error during worker registration' });
  }
});

// ── Supervisor Login ──────────────────────────────────────────
router.post('/supervisor/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!isNonEmptyString(email) || !isNonEmptyString(password)) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const sup = await Supervisor.findOne({ email: email.trim() });
    if (!sup || !(await bcrypt.compare(password, sup.password))) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = jwt.sign({ id: sup._id, role: 'supervisor' }, getJwtSecret(), { expiresIn: '7d' });
    return res.json({ token, supervisor: { id: sup._id, name: sup.name, site: sup.site } });
  } catch {
    return res.status(500).json({ error: 'Server error during supervisor login' });
  }
});

// ── Supervisor Register ───────────────────────────────────────
router.post('/supervisor/register', async (req, res) => {
  try {
    const { name, email, phone, password, site } = req.body || {};
    if (
      !isNonEmptyString(name) ||
      !isNonEmptyString(email) ||
      !isNonEmptyString(phone) ||
      !isNonEmptyString(password) ||
      !isNonEmptyString(site)
    ) {
      return res.status(400).json({ error: 'Missing required supervisor registration fields' });
    }

    const hash = await bcrypt.hash(password, 10);
    const sup = await Supervisor.create({
      name: name.trim(),
      email: email.trim(),
      phone: phone.trim(),
      password: hash,
      site: site.trim(),
    });
    return res.status(201).json({ id: sup._id, name: sup.name });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ error: 'Account already exists' });
    }
    return res.status(500).json({ error: 'Server error during supervisor registration' });
  }
});

module.exports = router;
