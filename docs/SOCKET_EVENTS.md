# SafeNode Socket.IO Event Contract

## Connection & Room Isolation

- **Handshake Auth**: Client passes JWT in `socket.handshake.auth.token` or `Authorization: Bearer <token>`.
- **Server Verification**: `initSocket()` in `backend/services/socket.js` verifies the JWT signature and checks the `Worker` or `Supervisor` document in MongoDB before allowing connection. Invalid, missing, or expired tokens are rejected with `Authentication error`.
- **Server-Derived Rooms**:
  - Supervisor joins `supervisor:<supervisorId>` and caches `socket.data.assignedWorkers` from MongoDB.
  - Worker joins `worker:<workerId>`.
  - Clients can never join arbitrary rooms or specify another admin/worker ID.

## Event Table

| Event | Sender | Intended Recipient | Sample Payload (Synthetic) | Recovery Behavior | Permissions |
|---|---|---|---|---|---|
| `sensor:reading` | Server (`routes/sensors.js`) | Currently assigned supervisor room `supervisor:<id>` | `{ "workerId": "65f...011", "timestamp": "2026-01-01T10:00:00.000Z", "accelMagnitude": 9.74, "isFall": false, "isInactive": false }` | Ephemeral live telemetry; historical readings recovered via `GET /api/sensors/history/:workerId` | Verified supervisor with `workerId` in `assignedWorkers` |
| `alert:new` | Server (`services/alertDelivery.js`) | Assigned supervisor room `supervisor:<id>` & owning worker room `worker:<id>` | `{ "alertId": "65f...101", "workerId": "65f...011", "workerName": "User One", "site": "Mine Block-1", "type": "MANUAL_SOS", "status": "SENT", "version": 1, "gps": { "lat": 28.6139, "lng": 77.209 }, "timestamp": "2026-01-01T10:01:00.000Z" }` | Durable `Alert` persisted before emit; missed events recovered via `alerts:sync` or `GET /api/alerts/sync` | Verified owner worker or currently assigned supervisor only; unlinked workers emit to `worker:<id>` only |
| `alert:updated` | Server (`routes/alerts.js`) | Assigned supervisor room `supervisor:<id>` & owning worker room `worker:<id>` | `{ "alertId": "65f...101", "workerId": "65f...011", "status": "CANCELLED", "version": 2, "cancelledAt": "2026-01-01T10:01:15.000Z", "updatedAt": "2026-01-01T10:01:15.000Z" }` | Clients merge by `version` (higher version wins); `CANCELLED`/`RESOLVED` alerts never revert to active on replay | Triggered only by valid atomic transition (`acknowledge`, `view`, `resolve`, `cancel`) |
| `assignment:revoked` | Server (`services/socket.js`) | Previous supervisor's open sockets (`supervisor:<oldId>`) | `{ "workerId": "65f...011" }` | Immediately removes `workerId` from `socket.data.assignedWorkers` so future events stop even on open sockets | Emitted automatically on `approve-link` reassignment or `DELETE /api/supervisors/workers/:workerId` |
| `assignment:granted` | Server (`services/socket.js`) | New supervisor's open sockets (`supervisor:<newId>`) | `{ "workerId": "65f...011" }` | Adds `workerId` to `socket.data.assignedWorkers` without requiring reconnect | Emitted automatically on `approve-link` confirmation |
| `assignment:refresh` | Connected client | Server (`socket.js`) → `ack` callback | Request: `{}` → Ack: `{ "ok": true, "workerIds": ["65f...011"] }` | Re-queries MongoDB to refresh `assignedWorkers` / `supervisorId` on reconnect | Authenticated `worker` or `supervisor` socket |
| `alerts:sync` | Connected client | Server (`socket.js`) → `ack` callback | Request: `{ "since": "2026-01-01T10:00:00.000Z", "limit": 100 }` → Ack: `{ "ok": true, "alerts": [...], "serverTime": "..." }` | Queries durable `Alert` records ordered by `{ updatedAt: 1, _id: 1 }`, including `CANCELLED` & `RESOLVED` | Revalidates current DB assignment on every call |
| `alert:viewed` | Supervisor client | Server (`socket.js`) → `ack` callback | Request: `{ "alertId": "65f...101" }` → Ack: `{ "ok": true, "alertId": "65f...101", "viewedAt": "...", "version": 2 }` | Updates durable `viewedAt` & increments `version` | Supervisor role + currently assigned to alert's worker |
