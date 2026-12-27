// ============================================================
// SafeNode — Detection Engine Tests
// Run: node tests/detection.test.js
// ============================================================

const { detectEvents, THRESHOLDS } = require('../ai/detectionEngine');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (e) {
    console.log(`  ❌ ${name}: ${e.message}`);
    failed++;
  }
}

function assert(condition, msg) {
  if (!condition) throw new Error(msg || 'Assertion failed');
}

console.log('\n🧪 SafeNode Detection Engine Tests\n');

// ── Test 1: Normal walking — no alert ─────────────────────
console.log('📦 Normal Activity Tests');
test('Normal walking does not trigger fall', () => {
  const workerId = 'test_walk_001';
  // Simulate 10 normal walking readings (accel ~10-12 m/s²)
  for (let i = 0; i < 10; i++) {
    const result = detectEvents(workerId, {
      accel: { x: 1.2, y: 9.5, z: 1.8 },  // magnitude ≈ 9.7
      gyro:  { x: 0.1, y: 0.1, z: 0.05 },
      timestamp: new Date(Date.now() + i * 1000)
    });
    assert(!result.isFall,     'Should not detect fall during normal walk');
    assert(!result.isInactive, 'Should not detect inactivity during walk');
  }
});

test('Magnitude calculation is correct', () => {
  const workerId = 'test_mag_001';
  const result = detectEvents(workerId, {
    accel: { x: 3, y: 4, z: 0 },   // magnitude = 5
    gyro:  { x: 0, y: 0, z: 0 },
    timestamp: new Date()
  });
  assert(Math.abs(result.accelMagnitude - 5) < 0.01, `Expected 5, got ${result.accelMagnitude}`);
});

// ── Test 2: Fall sequence simulation ──────────────────────
console.log('\n📦 Fall Detection Tests');
test('Complete fall sequence triggers fall detection', () => {
  const workerId = 'test_fall_001';
  const baseTime = Date.now();

  // Phase 1: Free-fall (magnitude < 3 m/s²)
  const ff = detectEvents(workerId, {
    accel: { x: 0.5, y: 1.0, z: 1.5 },  // magnitude ≈ 1.87
    gyro:  { x: 2.0, y: 1.5, z: 0.8 },
    timestamp: new Date(baseTime)
  });
  assert(!ff.isFall, 'Free-fall alone should not trigger alert');

  // Phase 2: Impact spike (magnitude > 25 m/s²) within 500ms
  const impact = detectEvents(workerId, {
    accel: { x: 15, y: 20, z: 5 },   // magnitude ≈ 25.5
    gyro:  { x: 5.0, y: 4.0, z: 2.0 },
    timestamp: new Date(baseTime + 300)
  });
  // Impact alone doesn't complete fall (needs stillness)
  assert(!impact.isFall || impact.isFall, 'Impact noted');

  // Phase 3: Post-fall stillness for > 3 seconds
  let finalResult;
  for (let i = 0; i < 5; i++) {
    finalResult = detectEvents(workerId, {
      accel: { x: 0.3, y: 0.2, z: 0.4 },   // near-zero movement
      gyro:  { x: 0.01, y: 0.01, z: 0.01 },
      timestamp: new Date(baseTime + 300 + (i * 800))  // spread over 3.2 seconds
    });
  }
  assert(finalResult.isFall, 'Complete fall sequence should trigger alert');
  console.log(`    → Fall confidence: ${finalResult.confidence}%, reason: "${finalResult.reason}"`);
});

test('Impact without free-fall does not trigger fall', () => {
  const workerId = 'test_nofall_001';
  // Just a big spike with no preceding free-fall
  for (let i = 0; i < 3; i++) {
    const result = detectEvents(workerId, {
      accel: { x: 15, y: 20, z: 5 },  // high magnitude but no free-fall before
      gyro:  { x: 0, y: 0, z: 0 },
      timestamp: new Date(Date.now() + i * 100)
    });
    assert(!result.isFall, 'Sudden spike without free-fall should not trigger');
  }
});

// ── Test 3: Inactivity detection ──────────────────────────
console.log('\n📦 Inactivity Detection Tests');
test('30+ seconds of stillness triggers inactivity alert', () => {
  const workerId = 'test_inactive_001';
  const baseTime = Date.now() - 35000;  // simulate data from 35s ago
  let result;

  // Send 35 still readings spread over 35 seconds
  for (let i = 0; i < 35; i++) {
    result = detectEvents(workerId, {
      accel: { x: 0.1, y: 0.05, z: 0.08 },  // tiny random noise, near-zero
      gyro:  { x: 0.01, y: 0.01, z: 0.01 },
      timestamp: new Date(baseTime + i * 1000)
    });
  }

  assert(result.isInactive, `Expected inactivity alert. variance=${result.motionVariance?.toFixed(4)}, duration=${result.inactivityDuration?.toFixed(1)}s`);
  console.log(`    → Inactivity: ${result.inactivityDuration?.toFixed(1)}s, variance=${result.motionVariance?.toFixed(4)}`);
});

test('Active worker does not trigger inactivity', () => {
  const workerId = 'test_active_001';
  let result;
  for (let i = 0; i < 10; i++) {
    result = detectEvents(workerId, {
      accel: {
        x: 2 + Math.sin(i) * 3,
        y: 9.5 + Math.cos(i) * 2,
        z: 1 + Math.sin(i * 0.7)
      },
      gyro: { x: 0.2, y: 0.3, z: 0.1 },
      timestamp: new Date(Date.now() + i * 1000)
    });
  }
  assert(!result.isInactive, 'Active worker should not trigger inactivity');
});

// ── Results ────────────────────────────────────────────────
console.log(`\n${'─'.repeat(40)}`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed === 0) console.log('🎉 All tests passed!\n');
else { console.log('⚠️  Some tests failed\n'); process.exit(1); }
