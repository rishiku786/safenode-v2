// ============================================================
// SafeNode — Detection Engine Jest Unit & Edge-Case Suite
// Integrates detectionEngine coverage into Jest without modifying
// the standalone tests/detection.test.js runner.
// ============================================================

const {
  detectEvents,
  calibrate,
  THRESHOLDS,
  cleanupStaleStates,
  getStateCount,
  resetStates,
} = require('../ai/detectionEngine');

describe('Detection Engine (Jest Coverage & Edge Cases)', () => {
  beforeEach(() => {
    resetStates();
  });

  test('normal walking and magnitude calculation remain accurate', () => {
    const t0 = 1700000000000;
    for (let i = 0; i < 10; i += 1) {
      const res = detectEvents('w_walk', {
        accel: { x: 1.2, y: 9.5, z: 1.8 },
        gyro: { x: 0.1, y: 0.1, z: 0.05 },
        timestamp: new Date(t0 + i * 1000),
      });
      expect(res.isFall).toBe(false);
      expect(res.isInactive).toBe(false);
    }

    const magRes = detectEvents('w_mag', {
      accel: { x: 3, y: 4, z: 0 },
      timestamp: new Date(t0),
    });
    expect(magRes.accelMagnitude).toBeCloseTo(5, 4);
  });

  test('3-stage fall sequence triggers fall; impact without free-fall does not', () => {
    const base = 1700000100000;
    const ff = detectEvents('w_fall', {
      accel: { x: 0.5, y: 1.0, z: 1.5 },
      timestamp: new Date(base),
    });
    expect(ff.isFall).toBe(false);

    const impact = detectEvents('w_fall', {
      accel: { x: 15, y: 20, z: 5 },
      timestamp: new Date(base + 300),
    });
    expect(impact.isFall).toBe(false);

    let finalRes;
    for (let i = 0; i < 5; i += 1) {
      finalRes = detectEvents('w_fall', {
        accel: { x: 0.3, y: 0.2, z: 0.4 },
        timestamp: new Date(base + 300 + i * 800),
      });
    }
    expect(finalRes.isFall).toBe(true);
    expect(finalRes.confidence).toBeGreaterThan(0);

    // Impact without free-fall
    for (let i = 0; i < 3; i += 1) {
      const spike = detectEvents('w_spike', {
        accel: { x: 15, y: 20, z: 5 },
        timestamp: new Date(base + i * 100),
      });
      expect(spike.isFall).toBe(false);
    }
  });

  test('30+ seconds of low-variance stillness triggers inactivity; active movement does not', () => {
    const base = 1700000200000;
    let res;
    for (let i = 0; i < 35; i += 1) {
      res = detectEvents('w_inactive', {
        accel: { x: 0.1, y: 0.05, z: 0.08 },
        timestamp: new Date(base + i * 1000),
      });
    }
    expect(res.isInactive).toBe(true);
    expect(res.inactivityDuration).toBeGreaterThanOrEqual(THRESHOLDS.INACTIVITY_WINDOW / 1000);

    let activeRes;
    for (let i = 0; i < 10; i += 1) {
      activeRes = detectEvents('w_active', {
        accel: { x: 2 + Math.sin(i) * 3, y: 9.5 + Math.cos(i) * 2, z: 1 },
        timestamp: new Date(base + i * 1000),
      });
    }
    expect(activeRes.isInactive).toBe(false);
  });

  test('maintains independent per-worker states, handles out-of-order timestamps, calibrate, and bounded cleanup', () => {
    const base = 1700000300000;
    // Free-fall on worker A does not affect worker B
    detectEvents('w_A', { accel: { x: 0.5, y: 0.5, z: 0.5 }, timestamp: new Date(base) });
    const bImpact = detectEvents('w_B', { accel: { x: 15, y: 20, z: 5 }, timestamp: new Date(base + 200) });
    expect(bImpact.isFall).toBe(false);

    // Expired fall sequence resets cleanly
    const lateStill = detectEvents('w_A', {
      accel: { x: 0.1, y: 0.1, z: 0.1 },
      timestamp: new Date(base + THRESHOLDS.FALL_TIME_WINDOW + THRESHOLDS.STILLNESS_DURATION + 1000),
    });
    expect(lateStill.isFall).toBe(false);

    // Out-of-order older timestamp does not crash
    const older = detectEvents('w_A', {
      accel: { x: 1, y: 9.8, z: 1 },
      timestamp: new Date(base - 2000),
    });
    expect(older.isFall).toBe(false);

    // Calibrate helper
    expect(calibrate('w_A', [])).toBeNull();
    const cal = calibrate('w_A', [
      { accel: { x: 0, y: 9.81, z: 0 } },
      { accel: { x: 0, y: 9.81, z: 0 } },
    ]);
    expect(cal.baselineMagnitude).toBeCloseTo(9.81, 2);
    expect(cal.sampleCount).toBe(2);

    // Bounded stale state cleanup
    expect(getStateCount()).toBe(2);
    cleanupStaleStates(base + 20 * 60 * 1000, 10 * 60 * 1000, 100);
    expect(getStateCount()).toBe(0);

    // Max entry eviction
    for (let i = 0; i < 5; i += 1) {
      detectEvents(`w_cap_${i}`, { accel: { x: 1, y: 9.8, z: 1 }, timestamp: new Date(base) });
    }
    cleanupStaleStates(base + 1000, 60000, 3);
    expect(getStateCount()).toBe(3);
  });
});
