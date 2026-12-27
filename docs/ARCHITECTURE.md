# SafeNode V2 — System Architecture

## 1. High-Level System Architecture

```mermaid
flowchart LR
  subgraph Mobile["Flutter Mobile Client (mobile/)"]
    W["Worker Dashboard\nConsent + Sensors + Sim + Offline Queue"]
    S["Supervisor Console\nLive Feed + Sync + Ack/Resolve"]
  end

  subgraph Backend["Node.js + Express + Socket.IO (backend/)"]
    AUTH["JWT Auth & Role/Assignment Guard\n(auth.js, authorize.js)"]
    IDEMP["Atomic Idempotency\n(EventReceipt)"]
    AI["3-Stage Detection Engine\n(detectionEngine.js)"]
    DELIV["Durable Delivery & Bounded Retry\n(alertDelivery.js)"]
    SOCK["Room-Isolated Socket.IO\n(socket.js)"]
    OPS["/health, /ready, /metrics, /api-docs"]
  end

  subgraph Storage["Data & Push"]
    MDB[("MongoDB\nworkers | supervisors\nsensordatas | alerts | eventreceipts")]
    FCM["Firebase Cloud Messaging\n(Mocked in tests)"]
  end

  W -- "HTTP POST /sensors/data, /alerts/sos" --> AUTH
  AUTH --> IDEMP --> AI --> MDB
  AI --> DELIV
  DELIV --> SOCK --> S
  DELIV --> FCM --> S
  S -- "HTTP GET /alerts/sync, PATCH ack/resolve" --> AUTH
```

## 2. Database Relationships

```mermaid
erDiagram
  SUPERVISOR ||--o{ WORKER : "assigned (1 supervisor per worker)"
  WORKER ||--o{ SENSORDATA : "generates time-series"
  WORKER ||--o{ ALERT : "triggers"
  SUPERVISOR ||--o{ ALERT : "receives within assignment"
  WORKER ||--o{ EVENTRECEIPT : "deduplicates by (workerId, scope, eventId)"
  ALERT ||--o| EVENTRECEIPT : "optional link"
```

## 3. Alert Lifecycle & Concurrency Protection

```mermaid
stateDiagram-v2
  [*] --> SENT : "Persisted BEFORE Socket/FCM emit (v1)"
  SENT --> ACKNOWLEDGED : "Assigned supervisor PATCH /acknowledge ($inc version)"
  SENT --> RESOLVED : "Assigned supervisor PATCH /resolve ($inc version)"
  ACKNOWLEDGED --> RESOLVED : "Assigned supervisor PATCH /resolve ($inc version)"
  SENT --> CANCELLED : "Owning worker PATCH /cancel within window ($inc version)"
  RESOLVED --> [*]
  CANCELLED --> [*]
```

- Concurrent `cancel` vs `resolve` requests execute atomic MongoDB `findOneAndUpdate` conditioned on `status`. Exactly one request updates the document (`200`), and the losing request receives `409 Conflict`.

## 4. Sensor-to-Supervisor Event Flow & Reconnect Sync

```mermaid
sequenceDiagram
  participant W as Worker App
  participant API as Express API
  participant DB as MongoDB
  participant IO as Socket.IO
  participant S as Supervisor App

  W->>API: POST /api/alerts/sos { eventId, gps }
  API->>DB: Insert EventReceipt (unique workerId+scope+eventId)
  API->>DB: Insert Alert (status=SENT, version=1)
  API->>IO: Emit alert:new -> room supervisor:<id>
  IO-->>S: alert:new
  Note over S: Supervisor disconnects; worker cancels alert (v2 CANCELLED)
  S->>IO: Reconnect + alerts:sync { since }
  IO->>DB: Revalidate assignment & query { updatedAt >= since }
  IO-->>S: Ordered alerts [v2 CANCELLED] (never reverts to active)
```

## 5. Offline Queue Synchronization Sequence

```mermaid
sequenceDiagram
  participant UI as Worker UI
  participant Q as OfflineQueueService
  participant API as Backend API

  UI->>Q: Enqueue SOS (priority) or sensor (with stable eventId + timestamp)
  Note over UI: UI clearly warns SOS is saved locally, NOT delivered
  UI->>Q: Connectivity restored -> flush()
  Q->>API: 1. POST /api/alerts/sos (preserves eventId)
  API-->>Q: 201 / 200 duplicate -> remove from local queue
  Q->>API: 2. POST /api/sensors/batch (chunks of 50)
  API-->>Q: 200 -> remove chunk from local queue
```

## 6. Detection Engine Assumptions, Storage Growth & Scaling Notes

- **Three-Stage Fall Detection (`backend/ai/detectionEngine.js`)**:
  1. Free-fall: acceleration magnitude `< 3.0 m/s²`
  2. Impact: spike `> 25.0 m/s²` within `500 ms`
  3. Stillness: `< 2.5 m/s²` sustained after `>= 3000 ms`
  - **Limitation**: Heuristic biomechanical thresholds only — **not medically validated or production-certified**. Phone orientation, mattress tests, or dropped phones without injury can trigger false positives (mitigated by worker false-alert cancellation).
- **In-Memory State & Multi-Instance Behavior**: `workerStates` is stored in a process-local `Map` bounded by idle TTL (`10 min`) and max capacity (`10,000` entries via `cleanupStaleStates()`). A backend restart resets active fall-sequence timers (though persisted `Alert`, `SensorData`, and `EventReceipt` records survive in MongoDB). Scaling horizontally across multiple Node.js instances would require sticky sessions by `workerId` or external shared state (and Socket.IO adapter).
- **Sensor Storage Growth**: At 1 reading/second/worker, 1 active worker generates `3,600` `SensorData` docs/hour (`~28,800` per 8-hour shift). No automatic TTL deletion is enabled so existing safety records remain preserved unless an explicit retention policy is approved.
- **Delivery Guarantees**: SafeNode provides **at-least-once** notification attempt semantics with idempotent client deduplication (`eventId`), durable persist-before-emit, bounded FCM retries (`max 3`), and cursor-based Socket.IO/HTTP reconciliation — not formal exactly-once delivery across external push networks.
