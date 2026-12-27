# SafeNode V2 — Performance Benchmarks (Observed Local Results)

All benchmarks were executed against isolated local `MongoMemoryServer` (`MongoDB 8.3.16`) instances with synthetic workers, synthetic GPS coordinates, and mocked Firebase FCM. **No production database or live users were targeted.**

## Environment

| Parameter | Observed Value |
|---|---|
| OS | `Windows_NT 10.0.26300 (x64)` |
| CPU | `AMD Ryzen 7 5700U with Radeon Graphics` (16 logical cores) |
| RAM | `15.34 GB` |
| Node.js | `v24.14.1` |
| MongoDB | `8.3.16` (in-process `mongodb-memory-server`) |

## Reproducible Commands

```bash
cd backend
npm run bench:all                         # Runs all 4 benchmarks below
node benchmarks/database.benchmark.js     # Benchmark 1 only
node benchmarks/ingestion.benchmark.js    # Benchmark 2 only
node benchmarks/socket.benchmark.js       # Benchmark 3 only
node benchmarks/idempotency.benchmark.js  # Benchmark 4 only
```

---

## Benchmark 1 — Database Query Optimization (`5,000` & `15,000` Synthetic Alerts)

Warm-up: `5` runs per query. Measured: `40` repeated runs on the exact same dataset before (`COLLSCAN`) and after (`IXSCAN`) syncing compound indexes on `Alert` and `Worker`.

### 5,000 Alerts / 5,000 Sensor Readings

| Query | Before Stage (Docs Examined) | After Stage (Docs Examined) | Docs Examined Reduction | Before Avg / P50 / P95 / P99 (ms) | After Avg / P50 / P95 / P99 (ms) | Avg Latency Change |
|---|---|---|---|---|---|---|
| Supervisor Unresolved (`$in: [SENT, ACKNOWLEDGED]`) | `COLLSCAN` (5,000) | `IXSCAN` (100) | **98.00%** | `14.153 / 12.976 / 21.014 / 24.574` | `6.862 / 6.024 / 11.581 / 17.385` | **-51.52%** |
| Active `SENT` Alerts | `COLLSCAN` (5,000) | `IXSCAN` (50) | **99.00%** | `21.037 / 20.755 / 26.539 / 27.650` | `8.217 / 6.726 / 14.755 / 17.823` | **-60.94%** |
| Alert Sync Cursor (`updatedAt >= since`) | `COLLSCAN` (5,000) | `IXSCAN` (100) | **98.00%** | `38.734 / 32.523 / 67.522 / 118.761` | `11.125 / 10.943 / 16.338 / 16.978` | **-71.28%** |
| Paginated Alert List (`page=3, limit=25`) | unindexed | indexed | — | `30.904 / 30.354 / 44.706 / 48.998` | `8.252 / 7.662 / 15.403 / 22.491` | **-73.30%** |
| Worker Sensor History (Time-Series) | — | `IXSCAN` (2 buckets) | — | — | `16.261 / 14.712 / 30.877 / 34.179` | — |

### 15,000 Alerts / 10,000 Sensor Readings

| Query | Before Stage (Docs Examined) | After Stage (Docs Examined) | Docs Examined Reduction | Before Avg / P50 / P95 / P99 (ms) | After Avg / P50 / P95 / P99 (ms) | Avg Latency Change |
|---|---|---|---|---|---|---|
| Supervisor Unresolved (`$in: [SENT, ACKNOWLEDGED]`) | `COLLSCAN` (15,000) | `IXSCAN` (100) | **99.33%** | `27.037 / 26.417 / 34.057 / 37.546` | `2.944 / 2.783 / 4.971 / 5.473` | **-89.11%** |
| Active `SENT` Alerts | `COLLSCAN` (15,000) | `IXSCAN` (50) | **99.67%** | `25.878 / 25.606 / 32.897 / 35.796` | `3.360 / 3.360 / 4.792 / 6.978` | **-87.02%** |
| Alert Sync Cursor (`updatedAt >= since`) | `COLLSCAN` (15,000) | `IXSCAN` (100) | **99.33%** | `27.593 / 25.679 / 38.700 / 46.017` | `4.795 / 4.469 / 6.598 / 7.657` | **-82.62%** |
| Paginated Alert List (`page=3, limit=25`) | unindexed | indexed | — | `36.871 / 34.995 / 51.938 / 53.464` | `2.973 / 2.747 / 4.973 / 5.044` | **-91.94%** |
| Worker Sensor History (Time-Series) | — | `IXSCAN` (3 buckets) | — | — | `6.395 / 6.017 / 8.528 / 9.884` | — |

> Note: Reduction in examined documents (`98%–99.67%`) reflects index selectivity and is reported separately from actual wall-clock latency improvements (`51.52%–91.94%`).

---

## Benchmark 2 — Sensor Ingestion Throughput (`autocannon`)

Workload: `POST /api/sensors/data` with synthetic accel/gyro/GPS payload, `1s` warm-up followed by `5s` per concurrency tier on loopback `127.0.0.1`. (Autocannon reports `p97.5` alongside `p50` and `p99`.)

| Concurrency | Req/sec | Successful (5s) | Avg (ms) | P50 (ms) | P97.5 (ms) | P99 (ms) | Failed % | Process RSS (MB) |
|---|---|---|---|---|---|---|---|---|
| 10 | `118.2` | `591` | `83.88` | `79` | `113` | `202` | `0%` | `343.12` |
| 25 | `128.2` | `641` | `195.76` | `184` | `283` | `288` | `0%` | `347.71` |
| 50 | `120.2` | `601` | `403.75` | `373` | `610` | `626` | `0%` | `350.89` |
| 100 | `133.6` | `668` | `758.14` | `740` | `1032` | `1134` | `0%` | `354.94` |

---

## Benchmark 3 — Socket.IO Alert Delivery & Sync Latency

Measured from simulated `POST /api/alerts/sos` creation to receipt of `alert:new` by an authenticated supervisor client (`5` warm-up runs, `50` measured runs on loopback `127.0.0.1`). **Separate from physical Firebase FCM delivery latency** (FCM was mocked).

| Metric | Observed Value |
|---|---|
| Successful Socket.IO Deliveries | `50 / 50` |
| Average Delivery Latency | `60.064 ms` |
| Median (P50) Delivery Latency | `58.776 ms` |
| P95 Delivery Latency | `81.336 ms` |
| Reconnect `alerts:sync` (55 alerts) | `41.45 ms` |
| Duplicate Deliveries | `0` |

---

## Benchmark 4 — Event Idempotency Under Concurrent Duplicate Bursts

Workload: `25` logical SOS events each retried `4` times concurrently (`100` total HTTP requests).

| Metric | Observed Value |
|---|---|
| Total Attempted Requests | `100` |
| Unique Logical Events | `25` |
| Actual Persisted `Alert` Records | `25` |
| Duplicate Requests Coalesced (`200 duplicate: true`) | `75` |
| Duplicate `Alert` Records Created | `0` |
| Mock Notifications Sent | `25` |
| Total Processing Duration | `2046.85 ms` |

## Limitations

- Single-machine local loopback execution (`MongoMemoryServer`) excludes cloud Atlas TLS/network latency and disk I/O contention.
- Simulated workers and mocked FCM adapters are not real mobile carrier networks or production Firebase latency.
