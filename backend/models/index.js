// ============================================================
// SafeNode — MongoDB Models
// ============================================================

const mongoose = require('mongoose');

// ── Worker Schema ────────────────────────────────────────────
const WorkerSchema = new mongoose.Schema({
  name:         { type: String, required: true },
  employeeId:   { type: String, required: true, unique: true },
  phone:        { type: String, required: true },
  email:        { type: String, required: true, unique: true },
  password:     { type: String, required: true },          // bcrypt hash
  site:         { type: String, required: true },          // e.g. "Mine Block-4"
  supervisorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Supervisor' },
  pendingSupervisorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Supervisor' },
  linkStatus:   { type: String, enum: ['UNLINKED', 'PENDING', 'LINKED'], default: 'UNLINKED' },
  fcmToken:     { type: String },                          // Firebase push token
  isActive:     { type: Boolean, default: true },
  lastSeen:     { type: Date, default: Date.now },
  createdAt:    { type: Date, default: Date.now }
});

WorkerSchema.index({ supervisorId: 1 });

// ── Supervisor Schema ────────────────────────────────────────
const SupervisorSchema = new mongoose.Schema({
  name:      { type: String, required: true },
  email:     { type: String, required: true, unique: true },
  password:  { type: String, required: true },
  phone:     { type: String, required: true },
  site:      { type: String, required: true },
  fcmToken:  { type: String },
  createdAt: { type: Date, default: Date.now }
});

// ── SensorData Schema ────────────────────────────────────────
const SensorDataSchema = new mongoose.Schema({
  workerId:    { type: mongoose.Schema.Types.ObjectId, ref: 'Worker', required: true },
  timestamp:   { type: Date, default: Date.now },

  // Accelerometer (m/s²)
  accel: {
    x: Number, y: Number, z: Number,
    magnitude: Number                  // √(x²+y²+z²)
  },

  // Gyroscope (rad/s)
  gyro: {
    x: Number, y: Number, z: Number
  },

  // GPS
  gps: {
    lat:      Number,
    lng:      Number,
    accuracy: Number,                  // meters
    altitude: Number
  },

  // Derived flags (set by backend AI module)
  isFall:     { type: Boolean, default: false },
  isInactive: { type: Boolean, default: false }
}, { timeseries: { timeField: 'timestamp', metaField: 'workerId', granularity: 'seconds' } });

// ── Alert Schema ─────────────────────────────────────────────
const AlertSchema = new mongoose.Schema({
  workerId:     { type: mongoose.Schema.Types.ObjectId, ref: 'Worker', required: true },
  supervisorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Supervisor' },
  eventId:      { type: String },

  type: {
    type: String,
    enum: ['FALL_DETECTED', 'INACTIVITY_DETECTED', 'MANUAL_SOS', 'CRASH_DETECTED'],
    required: true
  },

  status: {
    type: String,
    enum: ['SENT', 'ACKNOWLEDGED', 'RESOLVED', 'CANCELLED'],
    default: 'SENT'
  },

  version:           { type: Number, default: 1 },
  deliveryStatus:    { type: String, enum: ['PENDING', 'EMITTED', 'DELIVERED', 'FAILED', 'SKIPPED'], default: 'PENDING' },
  deliveryAttempts:  { type: Number, default: 0 },
  lastDeliveryError: { type: String },

  gps: { lat: Number, lng: Number },
  timestamp:      { type: Date, default: Date.now },
  updatedAt:      { type: Date, default: Date.now },
  emittedAt:      { type: Date },
  acknowledgedAt: { type: Date },
  viewedAt:       { type: Date },
  resolvedAt:     { type: Date },
  cancelledAt:    { type: Date },
  cancelReason:   { type: String },
  notes:          { type: String }
});

AlertSchema.index(
  { workerId: 1, eventId: 1 },
  { unique: true, partialFilterExpression: { eventId: { $type: 'string' } } }
);
AlertSchema.index({ supervisorId: 1, status: 1, timestamp: -1 });
AlertSchema.index({ supervisorId: 1, timestamp: -1 });
AlertSchema.index({ supervisorId: 1, updatedAt: 1, _id: 1 });
AlertSchema.index({ workerId: 1, type: 1, timestamp: -1 });

// ── EventReceipt Schema (Atomic Idempotency) ─────────────────
const EventReceiptSchema = new mongoose.Schema({
  workerId:        { type: mongoose.Schema.Types.ObjectId, ref: 'Worker', required: true },
  scope:           { type: String, enum: ['sensor', 'sos'], required: true },
  eventId:         { type: String, required: true },
  status:          { type: String, enum: ['IN_PROGRESS', 'COMPLETED'], default: 'IN_PROGRESS' },
  alertId:         { type: mongoose.Schema.Types.ObjectId, ref: 'Alert' },
  responsePayload: { type: mongoose.Schema.Types.Mixed },
  createdAt:       { type: Date, default: Date.now }
});

EventReceiptSchema.index({ workerId: 1, scope: 1, eventId: 1 }, { unique: true });

module.exports = {
  Worker:       mongoose.model('Worker',       WorkerSchema),
  Supervisor:   mongoose.model('Supervisor',   SupervisorSchema),
  SensorData:   mongoose.model('SensorData',   SensorDataSchema),
  Alert:        mongoose.model('Alert',        AlertSchema),
  EventReceipt: mongoose.model('EventReceipt', EventReceiptSchema)
};
