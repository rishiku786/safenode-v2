// ============================================================
// SafeNode — AI Detection Engine
// Fall Detection + Inactivity Detection
// ============================================================

/**
 * ALGORITHM OVERVIEW
 * ──────────────────
 * Fall Detection uses a 3-stage pipeline:
 *   1. FREE-FALL phase   — total acceleration drops below 3 m/s² (near-weightlessness)
 *   2. IMPACT phase      — spike > IMPACT_THRESHOLD within TIME_WINDOW ms after free-fall
 *   3. POST-FALL STILLNESS — near-zero movement after impact for STILLNESS_DURATION ms
 *
 * This mimics the biomechanical signature of a fall:
 *   float → smash → lying still
 *
 * Inactivity Detection:
 *   Track rolling variance of acceleration magnitude over a sliding window.
 *   If variance stays below INACTIVITY_THRESHOLD for INACTIVITY_WINDOW ms → alert.
 */

// ── Thresholds (tunable per environment) ────────────────────
const THRESHOLDS = {
  FREE_FALL_G:         3.0,    // m/s² — below this = free-fall
  IMPACT_ACCEL:       25.0,    // m/s² — above this = impact detected
  FALL_TIME_WINDOW:  500,      // ms   — free-fall → impact must occur within this
  STILLNESS_ACCEL:    2.5,     // m/s² — below this = post-fall stillness
  STILLNESS_DURATION: 3000,    // ms   — must be still for this long post-impact

  INACTIVITY_VARIANCE: 0.15,   // variance threshold — very low = no movement
  INACTIVITY_WINDOW:  30000,   // ms — 30 seconds of inactivity triggers alert
  INACTIVITY_SAMPLES: 30,      // minimum samples needed for inactivity check
};

// ── Worker state store (in-memory, keyed by workerId) ────────
// In production multi-instance setups, external shared state would be required;
// single-instance memory is bounded via idle TTL and max capacity cleanup.
const workerStates = new Map();
const DEFAULT_STATE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_STATES = 10000;

function cleanupStaleStates(now = Date.now(), maxIdleMs = DEFAULT_STATE_TTL_MS, maxEntries = DEFAULT_MAX_STATES) {
  for (const [id, st] of workerStates.entries()) {
    const lastActive = st.lastAccessTime || st.lastMotionTime || 0;
    if (now - lastActive > maxIdleMs) {
      workerStates.delete(id);
    }
  }
  while (workerStates.size > maxEntries) {
    const oldestKey = workerStates.keys().next().value;
    if (oldestKey === undefined) break;
    workerStates.delete(oldestKey);
  }
}

function getWorkerState(workerId, initTime) {
  const now = initTime || Date.now();
  if (workerStates.size > DEFAULT_MAX_STATES) {
    cleanupStaleStates(now);
  }
  if (!workerStates.has(workerId)) {
    workerStates.set(workerId, {
      recentSamples: [],         // last N sensor readings
      freeFallTime: null,        // timestamp when free-fall detected
      impactTime: null,          // timestamp when impact detected
      lastMotionTime: now,
      lastAccessTime: now,
      inFallSequence: false,
    });
  }
  const state = workerStates.get(workerId);
  state.lastAccessTime = now;
  return state;
}

function getStateCount() {
  return workerStates.size;
}

function resetStates() {
  workerStates.clear();
}

// ── Core magnitude calculator ─────────────────────────────────
function magnitude(x, y, z) {
  return Math.sqrt(x * x + y * y + z * z);
}

// ── Variance calculator over array ───────────────────────────
function variance(arr) {
  if (arr.length < 2) return 0;
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  const sq = arr.map(v => (v - mean) ** 2);
  return sq.reduce((a, b) => a + b, 0) / arr.length;
}

// ── Main Detection Function ───────────────────────────────────
/**
 * @param {string} workerId
 * @param {object} sensorReading - { accel: {x,y,z}, gyro: {x,y,z}, timestamp }
 * @returns {{ isFall: boolean, isInactive: boolean, confidence: number, reason: string }}
 */
function detectEvents(workerId, sensorReading) {
  const { accel, timestamp } = sensorReading;
  const now = timestamp ? new Date(timestamp).getTime() : Date.now();
  const state = getWorkerState(workerId, now);

  const accelMag = magnitude(accel.x, accel.y, accel.z);

  // ── Store sample ─────────────────────────────────────────
  state.recentSamples.push({ mag: accelMag, time: now });

  // Keep only last 60 seconds of samples (assume ~1/s = 60 max)
  state.recentSamples = state.recentSamples.filter(s => now - s.time < 60000);

  // ── Fall Detection (3-stage) ──────────────────────────────
  let isFall = false;
  let fallConfidence = 0;
  let fallReason = '';

  // Stage 1: Free-fall detection
  if (accelMag < THRESHOLDS.FREE_FALL_G && !state.inFallSequence) {
    state.freeFallTime = now;
    state.inFallSequence = true;
  }

  // Stage 2: Impact detection (must follow free-fall within time window)
  if (state.inFallSequence && state.freeFallTime) {
    const elapsed = now - state.freeFallTime;

    if (elapsed <= THRESHOLDS.FALL_TIME_WINDOW && accelMag > THRESHOLDS.IMPACT_ACCEL) {
      state.impactTime = now;
      fallConfidence = Math.min(100, Math.round((accelMag / THRESHOLDS.IMPACT_ACCEL) * 80));
      fallReason = `Impact ${accelMag.toFixed(1)} m/s² after free-fall phase`;
    }

    // Stage 3: Post-fall stillness (confirms victim is down)
    if (state.impactTime) {
      const postImpactElapsed = now - state.impactTime;
      if (postImpactElapsed >= THRESHOLDS.STILLNESS_DURATION &&
          accelMag < THRESHOLDS.STILLNESS_ACCEL) {
        isFall = true;
        fallConfidence = Math.min(100, fallConfidence + 20);
        fallReason += ` + stillness for ${(postImpactElapsed / 1000).toFixed(1)}s`;
        // Reset state after confirmed fall
        state.freeFallTime = null;
        state.impactTime = null;
        state.inFallSequence = false;
      }
    }

    // Reset if time window expired without impact
    if (elapsed > THRESHOLDS.FALL_TIME_WINDOW + THRESHOLDS.STILLNESS_DURATION) {
      state.freeFallTime = null;
      state.impactTime = null;
      state.inFallSequence = false;
    }
  }

  // ── Inactivity Detection ──────────────────────────────────
  let isInactive = false;
  let inactivityReason = '';

  if (accelMag > THRESHOLDS.STILLNESS_ACCEL) {
    state.lastMotionTime = now;  // worker is moving, update last motion
  }

  const inactivityDuration = now - state.lastMotionTime;
  const recentMags = state.recentSamples.map(s => s.mag);
  const motionVariance = variance(recentMags);

  if (
    inactivityDuration >= THRESHOLDS.INACTIVITY_WINDOW &&
    state.recentSamples.length >= THRESHOLDS.INACTIVITY_SAMPLES &&
    motionVariance < THRESHOLDS.INACTIVITY_VARIANCE
  ) {
    isInactive = true;
    inactivityReason = `No movement for ${(inactivityDuration / 1000).toFixed(0)}s, variance=${motionVariance.toFixed(3)}`;
  }

  return {
    isFall,
    isInactive,
    accelMagnitude: accelMag,
    confidence: fallConfidence,
    reason: isFall ? fallReason : (isInactive ? inactivityReason : 'normal'),
    inactivityDuration: inactivityDuration / 1000,
    motionVariance
  };
}

// ── Calibration helper (optional per-worker baseline) ────────
function calibrate(workerId, samples) {
  // Compute average resting magnitude for this worker's phone
  // Ideal resting accel ≈ 9.81 m/s² (gravity), but varies by phone orientation
  if (!samples || samples.length === 0) return null;
  const mags = samples.map(s => magnitude(s.accel.x, s.accel.y, s.accel.z));
  const avg = mags.reduce((a, b) => a + b, 0) / mags.length;
  return { baselineMagnitude: avg, sampleCount: samples.length };
}

module.exports = {
  detectEvents,
  calibrate,
  THRESHOLDS,
  cleanupStaleStates,
  getStateCount,
  resetStates,
};
