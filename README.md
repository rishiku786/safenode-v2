# SafeNode V2 — Real-Time Worker Safety Monitoring System

[![SafeNode CI](https://github.com/rishiku786/safenode-v2/actions/workflows/ci.yml/badge.svg)](https://github.com/rishiku786/safenode-v2/actions/workflows/ci.yml)

**SafeNode V2** is a real-time worker safety monitoring backend and Flutter mobile client that ingests accelerometer, gyroscope, and GPS telemetry to detect 3-stage falls, prolonged inactivity, and manual SOS emergencies — delivering role-isolated HTTP, Socket.IO, and Firebase FCM alerts with idempotent retries, offline synchronization, and MongoDB query optimization.

## Problem Statement

Industrial and field workers face fall, crash, and incapacitation risks where dedicated wearable hardware is costly. SafeNode uses smartphone motion and location telemetry with a consent-gated, assignment-scoped backend that prevents cross-tenant data leaks, deduplicates flaky mobile retries, and reconciles missed emergency updates across disconnects.

## Key Engineering Features

- **Role & Assignment Isolation**: JWT authentication (`worker` / `supervisor`) plus centralized DB assignment checks (`backend/middleware/authorize.js`) across HTTP routes and Socket.IO rooms, with immediate open-socket revocation (`assignment:revoked`) on worker reassignment.
- **Atomic Event Idempotency**: Scoped `EventReceipt` uniqueness (`workerId + scope + eventId`) coalesces concurrent retries into a single durable record while preserving full compatibility with older clients without `eventId`.
- **Persist-Before-Deliver & Bounded Retries**: Durable `Alert` records (`version`, `updatedAt`, `deliveryStatus`) persist in MongoDB before Socket.IO/FCM dispatch; bounded push retries recheck alert state (`CANCELLED`/`RESOLVED`) and supervisor assignment before every attempt, with startup recovery for interrupted deliveries.
- **Offline Queue & Cursor Reconnect Sync**: Persistent account-isolated Flutter offline queue prioritizes pending SOS emergencies over routine telemetry with exponential backoff; supervisors reconcile missed/cancelled alerts via `GET /api/alerts/sync` and Socket.IO `alerts:sync`.
- **Compound Index Optimization & Observability**: Compound MongoDB indexes cut unresolved-alert document scans by **98%–99.67%** (`COLLSCAN` → `IXSCAN`), paired with `/health`, `/ready`, non-PII `/metrics`, `X-Request-Id`, and Swagger UI (`/api-docs`).

## Technology Stack

- **Backend**: Node.js `v24`, Express.js `4`, MongoDB + Mongoose `8`, Socket.IO `4`, JWT (`jsonwebtoken`), `bcryptjs`, `helmet`, Firebase Admin SDK, `swagger-ui-express`
- **Mobile**: Flutter / Dart (`sensors_plus`, `geolocator`, `http`, `shared_preferences`, `socket_io_client`, `firebase_messaging`, `flutter_local_notifications`, `flutter_background_service`)
- **Quality & DevOps**: Jest, Supertest, `mongodb-memory-server`, Autocannon, Docker & Docker Compose, GitHub Actions, OpenAPI `3.0.3`

## System Architecture

```mermaid
flowchart LR
  W["Flutter Worker App\n(Sensors, Sim, Offline Queue)"] -- "HTTPS + JWT + eventId" --> API["Express + Socket.IO Server"]
  API --> AUTHZ["Role & Assignment Guard"]
  AUTHZ --> IDEMP["EventReceipt Idempotency"]
  IDEMP --> ENGINE["3-Stage Detection Engine"]
  ENGINE --> DB[("MongoDB\nTime-Series + Compound Indexes")]
  API --> RETRY["Bounded FCM Retry + Socket Rooms"]
  RETRY --> SUP["Supervisor Console\n(Live + Cursor Sync)"]
```

Detailed diagrams (Alert Lifecycle, Sensor-to-Supervisor Flow, Offline Sync Sequence, DB Relationships): [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Quick Start & Two-Minute Recruiter Demo

### 1. Run Isolated Automated Demo (No Mobile Device or External DB Required)
```bash
cd backend
npm install
npm run demo            # Automated end-to-end CLI walkthrough
npm run demo -- --serve # Interactive browser demo at http://127.0.0.1:5050/demo
```

### 2. Run Locally with Docker Compose
```bash
docker compose up --build
```
- API & Readiness: `http://localhost:5000/ready`
- Swagger UI: `http://localhost:5000/api-docs`

### 3. Run All Tests & Benchmarks
```bash
cd backend
npm test                # Standalone AI detection unit tests (6/6)
npm run test:coverage   # Jest integration, authz, Socket.IO, reliability & ops suites
npm run bench:all       # Reproducible local DB, Autocannon, Socket.IO & idempotency benchmarks
```

## Verified Results Summary

- **Automated Backend Testing (`npm run test:coverage`)**: **6 Jest suites / 28 tests passed** + **6 standalone detection tests passed** (`0` failed, `0` skipped) — **81.66% Statements**, **70.42% Branches**, **83.47% Functions**, **82.67% Lines** ([docs/TESTING.md](docs/TESTING.md)).
- **Database Benchmark (`15,000` synthetic alerts, local `MongoMemoryServer`)**: Compound indexes reduced supervisor unresolved alert scans from `15,000` (`COLLSCAN`, avg `27.037 ms`) to `100` (`IXSCAN`, avg `2.944 ms`, **-89.11%** avg latency) and active `SENT` queries to `50` docs (`3.360 ms`, **-87.02%** avg latency) ([docs/PERFORMANCE.md](docs/PERFORMANCE.md)).
- **Sensor Ingestion (`autocannon`, 10–100 concurrency)**: `118.2–133.6 req/s` with `0%` failed requests on single-node local loopback.
- **Socket.IO Alert Delivery (`50` alerts)**: `58.776 ms` median (`81.336 ms` P95) local loopback delivery, `0` duplicate deliveries.
- **Idempotency Burst (`100` requests = `25` events × `4` retries)**: `25` alerts persisted, `75` duplicates coalesced, `0` duplicate alerts created.

## Documentation Index

| Document | Contents |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Mermaid diagrams, authorization model, idempotency, sync & scaling notes |
| [docs/PERFORMANCE.md](docs/PERFORMANCE.md) | Observed DB, Autocannon, Socket.IO & idempotency benchmark tables |
| [docs/TESTING.md](docs/TESTING.md) | Backend coverage metrics, test suites & Flutter test inventory |
| [docs/SETUP.md](docs/SETUP.md) | Local backend/Flutter setup, observability endpoints & Firebase test device guide |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Render, AWS EC2 + NGINX WebSocket config, healthchecks & rollback checklist |
| [docs/DEMO.md](docs/DEMO.md) | Two-minute recruiter CLI & browser demo instructions |
| [docs/openapi.yaml](docs/openapi.yaml) | OpenAPI `3.0.3` REST API specification (also served at `/api-docs`) |
| [docs/SOCKET_EVENTS.md](docs/SOCKET_EVENTS.md) | Socket.IO event contract, room scoping & version reconciliation |
| [docs/postman_collection.json](docs/postman_collection.json) | Postman collection using synthetic variables |

## Engineering Trade-Offs & Known Limitations

- **Idempotency via `EventReceipt` vs Time-Series Unique Index**: MongoDB time-series collections (`SensorData`) do not support unique indexes, so idempotency uses a separate `EventReceipt` collection plus a `partialFilterExpression` unique index on `Alert`. Older clients omitting `eventId` stay compatible, though identical network retries without `eventId` cannot be deduplicated at the request layer.
- **In-Memory Detection State**: `detectionEngine.js` tracks per-worker rolling samples in a bounded in-memory `Map` (not medically certified); a process restart resets active fall-sequence timers while persisted alerts and receipts remain durable in MongoDB.
- **Verification Scope**: Backend HTTP, Socket.IO, idempotency, and DB benchmarks are verified locally via automated tests; Flutter SDK analysis/tests, Docker container startup, and physical-device Firebase FCM delivery are configured in CI/docs and marked pending device/container execution where local SDKs/daemons were absent.

## Credits

Built upon the original SafeNode hackathon foundation by the Data Miners team (`docs/GUIDE.md`), hardened and extended for end-to-end reliability, authorization, offline sync, benchmarking, testing, and DevOps reproducibility.
