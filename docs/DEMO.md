# SafeNode V2 — Two-Minute Recruiter & Interviewer Demo

No physical smartphones, real GPS, paid API keys, or Firebase credentials are required.

## Option A — Automated CLI Walkthrough (`npm run demo`)

```bash
cd backend
npm run demo
```

This starts an isolated `MongoMemoryServer`, mocks FCM, creates synthetic accounts `A1`, `A2`, and `U1` (linked to `A1`), connects authenticated Socket.IO clients, sends a normal reading, triggers a simulated SOS (`A1` receives, `A2` sees `0` events), replays the same `eventId` (deduplicated with `duplicate: true`), simulates `A1` disconnecting while another SOS arrives, reconnects `A1` to sync missed alerts, and resolves the alert.

## Option B — Interactive Browser Demo Page

```bash
cd backend
npm run demo -- --serve
```

Open `http://127.0.0.1:5050/demo` in any browser (and Swagger UI at `http://127.0.0.1:5050/api-docs`):
1. Click **Setup Synthetic Accounts (A1, A2, U1)** to register/login accounts and connect `A1` & `A2` Socket.IO rooms.
2. Click **Send Normal Reading** or **Simulate 3-Stage Fall** / **Simulate SOS** → observe `A1` receive the live alert while `A2` receives `0` events.
3. Click **Replay Duplicate SOS** → observe `200 { duplicate: true }` with zero extra DB records.
4. Click **Simulate A1 Disconnect**, trigger another SOS, then click **Reconnect A1 & Sync Missed** → observe missed alert recovery without duplicates.
5. Click **Acknowledge** and **Resolve** on the alert card to watch versioned state transitions.
