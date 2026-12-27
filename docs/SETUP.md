# SafeNode V2 — Local Setup, Observability & Firebase Device Guide

## 1. Backend Local Setup

```bash
cd backend
npm install
cp .env.example .env
# Edit .env with your local MONGO_URI and a long random JWT_SECRET
npm start
```

### Environment Variables (`backend/.env.example`)
- `PORT` (default `5000`)
- `MONGO_URI` (e.g., `mongodb://127.0.0.1:27017/safenode`)
- `JWT_SECRET` (random 256-bit secret; never commit `.env`)
- `FIREBASE_SERVICE_ACCOUNT` (optional stringified service account JSON; omitted in test/mock mode)
- `ALERT_CANCEL_WINDOW_MS` (optional, default `60000`)
- `ALERT_RETRY_MAX` (optional, default `3`)

## 2. Inspecting Health, Metrics & Swagger UI Locally

- **Liveness**: `GET http://localhost:5000/health`
- **DB Readiness**: `GET http://localhost:5000/ready` (runs MongoDB `ping()`, reports `dbPingDurationMs`)
- **Operational Metrics (Non-PII)**: `GET http://localhost:5000/metrics` (HTTP counts, durations, failure rate, sensor/alert counters, active Socket.IO connections, notification attempts/failures — zero user IDs or coordinates)
- **Interactive Swagger UI**: `http://localhost:5000/api-docs` (raw JSON at `/api-docs.json`)
- **Isolated Demo UI**: `cd backend && npm run demo -- --serve` → `http://127.0.0.1:5050/demo`

## 3. Flutter Mobile Setup & Test-Device Firebase Configuration

```bash
cd mobile
flutter pub get
flutter analyze
flutter test
# Point to local backend on Android emulator:
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:5000/api
```

### Enabling Real Firebase Push on a Test Device (Optional)
1. Create a Firebase test project and add Android app package `com.dataminers.safenode` (matching `mobile/android/AndroidManifest.xml`).
2. Download `google-services.json` into `mobile/android/app/` locally (do **not** commit real credentials).
3. Initialize Android Gradle wrapper (`flutter create .` inside `mobile/` if building an APK from a partial source checkout) and configure `FIREBASE_SERVICE_ACCOUNT` in `backend/.env`.
4. Without Firebase credentials, `NotificationService` safely skips push registration while Socket.IO & HTTP alerts continue working.
