// ============================================================
// SafeNode — Authorization, Assignment & Validation Helpers
// ============================================================

const mongoose = require('mongoose');
const { Worker, Alert } = require('../models');

function isValidObjectId(value) {
  return typeof value === 'string' &&
    mongoose.Types.ObjectId.isValid(value) &&
    String(new mongoose.Types.ObjectId(value)) === value;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Role enforcement middleware.
 */
function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    return next();
  };
}

/**
 * Centralized worker + assignment authorization lookup.
 * - Worker can only access own record.
 * - Supervisor can only access workers currently assigned to them.
 */
async function getAuthorizedWorkerForActor(workerId, actor) {
  if (!isValidObjectId(workerId)) {
    return { status: 400, error: 'Invalid workerId' };
  }

  const worker = await Worker.findById(workerId);
  if (!worker) {
    return { status: 404, error: 'Worker not found' };
  }

  if (actor.role === 'worker') {
    if (String(worker._id) !== String(actor.id)) {
      return { status: 403, error: 'Forbidden' };
    }
    return { worker };
  }

  if (actor.role === 'supervisor') {
    if (!worker.supervisorId || String(worker.supervisorId) !== String(actor.id)) {
      return { status: 403, error: 'Forbidden' };
    }
    return { worker };
  }

  return { status: 403, error: 'Forbidden' };
}

/**
 * Centralized alert + assignment authorization lookup.
 * - Worker can only act on their own alerts.
 * - Supervisor can only act on alerts assigned to them AND whose worker
 *   remains currently assigned to them.
 */
async function getAuthorizedAlertForActor(alertId, actor) {
  if (!isValidObjectId(alertId)) {
    return { status: 400, error: 'Invalid alertId' };
  }

  const alert = await Alert.findById(alertId);
  if (!alert) {
    return { status: 404, error: 'Alert not found' };
  }

  if (actor.role === 'worker') {
    if (String(alert.workerId) !== String(actor.id)) {
      return { status: 403, error: 'Forbidden' };
    }
    return { alert };
  }

  if (actor.role === 'supervisor') {
    if (!alert.supervisorId || String(alert.supervisorId) !== String(actor.id)) {
      return { status: 403, error: 'Forbidden' };
    }
    const worker = await Worker.findById(alert.workerId).select('supervisorId');
    if (!worker || !worker.supervisorId || String(worker.supervisorId) !== String(actor.id)) {
      return { status: 403, error: 'Forbidden' };
    }
    return { alert, worker };
  }

  return { status: 403, error: 'Forbidden' };
}

/**
 * Validate GPS object when present.
 */
function validateGps(gps) {
  if (gps === undefined || gps === null) return null;
  if (typeof gps !== 'object' || Array.isArray(gps)) {
    return 'Invalid GPS payload';
  }
  if (!isFiniteNumber(gps.lat) || gps.lat < -90 || gps.lat > 90) {
    return 'Invalid GPS latitude';
  }
  if (!isFiniteNumber(gps.lng) || gps.lng < -180 || gps.lng > 180) {
    return 'Invalid GPS longitude';
  }
  if (gps.accuracy !== undefined && gps.accuracy !== null && (!isFiniteNumber(gps.accuracy) || gps.accuracy < 0)) {
    return 'Invalid GPS accuracy';
  }
  if (gps.altitude !== undefined && gps.altitude !== null && !isFiniteNumber(gps.altitude)) {
    return 'Invalid GPS altitude';
  }
  return null;
}

/**
 * Validate sensor reading payload against current mobile client contract.
 */
function validateSensorReading(reading) {
  if (!reading || typeof reading !== 'object' || Array.isArray(reading)) {
    return 'Missing accelerometer data';
  }
  const { accel, gyro, gps, timestamp } = reading;
  if (!accel || typeof accel !== 'object' || accel.x === undefined) {
    return 'Missing accelerometer data';
  }
  if (!isFiniteNumber(accel.x) || !isFiniteNumber(accel.y) || !isFiniteNumber(accel.z)) {
    return 'Invalid accelerometer readings';
  }
  if (gyro !== undefined && gyro !== null) {
    if (
      typeof gyro !== 'object' ||
      Array.isArray(gyro) ||
      !isFiniteNumber(gyro.x) ||
      !isFiniteNumber(gyro.y) ||
      !isFiniteNumber(gyro.z)
    ) {
      return 'Invalid gyroscope readings';
    }
  }
  const gpsError = validateGps(gps);
  if (gpsError) return gpsError;

  if (timestamp !== undefined && timestamp !== null) {
    const parsed = new Date(timestamp);
    if (Number.isNaN(parsed.getTime())) {
      return 'Invalid timestamp';
    }
  }
  if (reading.eventId !== undefined && reading.eventId !== null) {
    const eventErr = validateEventId(reading.eventId);
    if (eventErr) return eventErr;
  }
  return null;
}

/**
 * Validate optional non-sensitive client eventId for idempotent retries.
 */
function validateEventId(eventId) {
  if (eventId === undefined || eventId === null) return null;
  if (typeof eventId !== 'string' || eventId.length === 0 || eventId.length > 128) {
    return 'eventId must be a non-empty string up to 128 characters';
  }
  if (!/^[A-Za-z0-9_.:-]+$/.test(eventId)) {
    return 'eventId contains invalid characters';
  }
  return null;
}

/**
 * Parse positive integer query parameter with upper bound.
 */
function parseBoundedInt(raw, defaultValue, maxValue) {
  if (raw === undefined || raw === null || raw === '') {
    return { value: defaultValue };
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > maxValue) {
    return { error: `limit must be an integer between 1 and ${maxValue}` };
  }
  return { value: num };
}

module.exports = {
  isValidObjectId,
  isFiniteNumber,
  requireRole,
  getAuthorizedWorkerForActor,
  getAuthorizedAlertForActor,
  validateGps,
  validateSensorReading,
  validateEventId,
  parseBoundedInt,
};
