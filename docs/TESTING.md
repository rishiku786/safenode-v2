# SafeNode V2 — Automated Testing & Coverage

## Backend Test Commands

```bash
cd backend
npm test             # Standalone detection tests (6 cases)
npm run test:api     # All Jest suites (unit, API, authz, Socket.IO, reliability, ops/perf)
npm run test:all     # Runs npm test && jest
npm run test:coverage # Runs Jest with full coverage across backend source files
```

## Observed Backend Test & Coverage Results

Run command: `cd backend && npm run test:coverage` (isolated `MongoMemoryServer` + mocked FCM, `0` skipped tests).

- **Standalone Detection Runner (`tests/detection.test.js`)**: `6 passed, 0 failed`
- **Jest Suites**: `6 passed, 6 total` — **`28 passed, 0 failed, 0 skipped`**
  - `tests/detection.unit.test.js`
  - `tests/baseline.api.test.js`
  - `tests/authz.api.test.js`
  - `tests/reliability.api.test.js`
  - `tests/ops.perf.test.js`
  - `tests/unit_ops.test.js`

| Scope | % Statements | % Branches | % Functions | % Lines |
|---|---|---|---|---|
| **All Backend Files** | **81.66%** | **70.42%** | **83.47%** | **82.67%** |
| `backend/ai/detectionEngine.js` | 97.61% | 85.45% | 100% | 98.64% |
| `backend/models/index.js` | 100% | 100% | 100% | 100% |
| `backend/middleware/auth.js` | 88.23% | 80.00% | 100% | 88.23% |
| `backend/middleware/authorize.js` | 82.95% | 88.63% | 100% | 83.33% |
| `backend/services/alertDelivery.js` | 87.95% | 83.33% | 88.88% | 88.60% |
| `backend/services/metrics.js` | 90.47% | 62.16% | 90.00% | 90.24% |
| `backend/routes/alerts.js` | 86.93% | 72.58% | 92.30% | 86.70% |
| `backend/routes/sensors.js` | 85.13% | 67.36% | 60.00% | 85.03% |
| `backend/routes/auth.js` | 83.87% | 79.31% | 100% | 83.87% |
| `backend/app.js` | 84.33% | 68.75% | 90.90% | 85.89% |

## Flutter Automated Tests (`mobile/test/`)

Implemented `9` Flutter unit & widget test cases across 4 files using `MockClient` and `SharedPreferences.setMockInitialValues({})`:
- `mobile/test/api_service_test.dart` (3 tests: login, SOS + 401 expiry, sensor payload structure)
- `mobile/test/offline_queue_test.dart` (3 tests: unique `eventId` + restart persistence, SOS priority + backoff, account isolation + bounded capacity + 401 pause)
- `mobile/test/socket_merge_test.dart` (1 test: version-aware merge preventing cancelled/resolved alerts from reverting)
- `mobile/test/widget_test.dart` (2 tests: `LoginScreen` role/register validation, `SupervisorDashboardScreen` worker & status filter rendering)

**Local Verification Status**: **NOT VERIFIED locally** because the Flutter SDK is not installed on this development machine. Configured in `.github/workflows/ci.yml` (`flutter` job) to execute `flutter pub get`, `flutter analyze`, and `flutter test` on CI.
