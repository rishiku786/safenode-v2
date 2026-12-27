# SafeNode — Worker Safety Monitoring Backend & Mobile Client

SafeNode monitors worker accelerometer, gyroscope, and GPS telemetry to detect 3-stage falls, prolonged inactivity, and manual SOS triggers, notifying the assigned supervisor with role-scoped HTTP, Socket.IO, and Firebase FCM alerts.

## Architecture (Sensor-to-Supervisor Path)

```
Worker Client (mobile/ Flutter or HTTP test client)
  │  POST /api/sensors/data  { accel, gyro, gps, timestamp, eventId? }
  │  POST /api/alerts/sos    { gps?, eventId? }
  ▼
Express API + JWT Auth + Centralized Assignment Check
  ├── Idempotency Receipt (EventReceipt unique { workerId, scope, eventId })
  ├── Detection Engine (backend/ai/detectionEngine.js: Free-fall -> Impact -> Stillness)
  ├── MongoDB Persistence (SensorData time-series + Alert persisted BEFORE delivery)
  └── Alert Delivery (backend/services/alertDelivery.js)
        ├── Socket.IO Room -> supervisor:<assignedSupervisorId> & worker:<id>
        └── Bounded FCM Retry (max 3 attempts; rechecks status & assignment each try)
              │
              ▼
Assigned Supervisor (A1 receives U1; A2 receives nothing; offline reconnect via GET /api/alerts/sync or alerts:sync)
```

## Repository Layout

- `backend/` — Node.js + Express + Mongoose + Socket.IO API (`server.js`, `app.js`, `routes/`, `middleware/`, `models/`, `services/`, `ai/`, `tests/`).
- `mobile/` — Existing Flutter worker mobile app (preserved untouched; see limitations below).
- `docs/` — [GUIDE.md](docs/GUIDE.md), [openapi.yaml](docs/openapi.yaml), and [SOCKET_EVENTS.md](docs/SOCKET_EVENTS.md).
- `.github/workflows/ci.yml` — Backend CI workflow running unit, API, authz, Socket.IO, reliability, and query-plan tests.
- `docker-compose.yml` & `backend/Dockerfile` — Local containerized MongoDB + backend setup (uses fake local-only defaults).

## Local Setup & Commands

### Prerequisites
- Node.js `v24+` (or `v18+`) and `npm`
- Local MongoDB (`mongodb://localhost:27017/safenode`) or Docker for running the server (`npm test` / `npm run test:api` use isolated `mongodb-memory-server` and require no external database).

### Install & Start Locally
```bash
cd backend
npm install
cp .env.example .env   # Edit MONGO_URI & JWT_SECRET locally (never commit .env)
npm start              # Starts HTTP + Socket.IO server on PORT (default 5000)
```

Or with Docker Compose (local MongoDB + backend):
```bash
docker compose up --build
```

### Run All Verification Tests (Isolated Local DB + Mocked FCM)
```bash
cd backend
npm test       # Runs AI detection unit tests (6/6)
npm run test:api  # Runs baseline, authz/Socket.IO, reliability, and ops/perf Jest suites
npm run test:all  # Runs both suites sequentially
```

## Synthetic Demo Fixtures

Use synthetic test accounts only (never real credentials):

| Fixture | Role | Email | Fake Password | Assignment |
|---|---|---|---|---|
| `A1` | Supervisor | `a1@example.test` | `demo-pass-a1` | Assigned to `U1` |
| `A2` | Supervisor | `a2@example.test` | `demo-pass-a2` | Assigned to `U2` |
| `U1` | Worker | `u1@example.test` | `demo-pass-u1` | Linked to `A1` |
| `U2` | Worker | `u2@example.test` | `demo-pass-u2` | Linked to `A2` |
| `U3` | Worker | `u3@example.test` | `demo-pass-u3` | Unlinked |

## Two-Minute Demo Flow (Simulated HTTP + Socket.IO)

1. **Setup**: Register `A1`, `A2`, `U1` (with `supervisorId: A1`), and `U2` (with `supervisorId: A2`) via `/api/auth/*/register`, then login to obtain `A1_TOKEN`, `A2_TOKEN`, and `U1_TOKEN`. Connect `A1` and `A2` Socket.IO clients using `{ auth: { token } }`.
2. **Success — `U1` Simulated Fall/SOS → `A1` Receives, `A2` Sees Nothing**:
   - `U1` sends `POST /api/alerts/sos` with `Authorization: Bearer <U1_TOKEN>` and `{ "eventId": "demo-sos-1", "gps": { "lat": 28.6139, "lng": 77.2090 } }`.
   - `A1` receives `alert:new` on Socket.IO (`supervisor:<A1>` room); `A2` receives nothing.
   - Re-sending the exact same request with `"eventId": "demo-sos-1"` returns `200 { ..., "duplicate": true }` with only 1 alert stored.
3. **Failure — Cross-Tenant Access Denied (`403 Forbidden`)**:
   - `A2` calls `GET /api/sensors/history/<U1_ID>` or `PATCH /api/alerts/<ALERT_ID>/resolve` with `A2_TOKEN` → receives `403 { "error": "Forbidden" }`.
4. **Disconnect & Recovery With Zero Duplicates**:
   - `A1` disconnects Socket.IO.
   - `U1` cancels the false alert via `PATCH /api/alerts/<ALERT_ID>/cancel` (within `ALERT_CANCEL_WINDOW_MS`, default `60000` ms), or triggers a second SOS (`"eventId": "demo-sos-2"`).
   - `A1` reconnects and calls `GET /api/alerts/sync?since=<LAST_SEEN_ISO>` (or Socket.IO `alerts:sync`). `A1` receives the reconciled list ordered by `{ updatedAt: 1, _id: 1 }` with `status: "CANCELLED"` (`version: 2`) so cancelled alerts do not reappear as active and no duplicates occur.

## Simulated / Test-Verified vs Device-Tested Status

- **Verified via Automated Local Tests** (`backend/tests/*.test.js`):
  - 3-stage fall & inactivity thresholds (`detection.test.js`)
  - Registration, login, sensor ingestion, alert lifecycle, unlinked worker handling (`baseline.api.test.js`)
  - Role enforcement, assignment isolation, confirmed reassignment revocation on open sockets, coordinate/payload validation (`authz.api.test.js`)
  - Parallel `eventId` deduplication, batch alert parity, offline reconnect replay, simulated process restart, concurrent cancel/resolve race, bounded notification retries (`reliability.api.test.js`)
  - 5,000-alert query plan & timing comparison (`COLLSCAN` vs `IXSCAN`), pagination, `/ready`, `X-Request-Id`, non-PII `/metrics` (`ops.perf.test.js`)
- **Pending Device / Runtime Verification (Not Executed)**:
  - Flutter mobile build & physical Android sensors/background service/real FCM delivery (`mobile/` has an existing broken `api_service.dart` import in `sensor_service.dart` and `background_service.dart`, left untouched to preserve existing mobile files).
  - Live Docker container build/run (`docker` CLI not installed in this environment).

## Optional Staging Checklist (AWS + NGINX WebSocket, Not Deployed)

1. **AWS EC2 / Compute**: Provision Node.js 24 LTS host behind security group allowing `80`/`443` from load balancer and private-only MongoDB Atlas / VPC peering.
2. **Environment**: Set real `MONGO_URI`, 256-bit `JWT_SECRET`, `FIREBASE_SERVICE_ACCOUNT`, `ALERT_CANCEL_WINDOW_MS`, and `NODE_ENV=production` in secrets manager (never in repo).
3. **NGINX Reverse Proxy (with WebSocket Upgrade for Socket.IO)**:
   ```nginx
   location / {
     proxy_pass http://127.0.0.1:5000;
     proxy_http_version 1.1;
     proxy_set_header Upgrade $http_upgrade;
     proxy_set_header Connection "upgrade";
     proxy_set_header Host $host;
     proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
     proxy_set_header X-Request-Id $request_id;
     proxy_read_timeout 65s;
   }
   ```
4. **Health & Readiness Probes**: Point load balancer health check to `GET /ready` (ensures MongoDB connectivity).
5. **Rollback**: Keep previous release artifact/container tag and PM2 process snapshot; revert traffic to previous target group / container tag and verify `/ready` returns `200` before draining old instances.
