# SafeNode V2 — Deployment Readiness & Staging Checklist

## Verification Status Distinction

- **Prepared**: `backend/render.yaml`, `backend/Dockerfile`, `docker-compose.yml`, graceful `SIGINT`/`SIGTERM` shutdown (`backend/server.js`), `/ready` probe, and example NGINX WebSocket config below.
- **Locally Verified**: Backend code, `/ready`, graceful shutdown, and non-production isolated tests (`npm run test:coverage`).
- **Not Verified Locally / Not Deployed**:
  - Live Docker container build/up (`docker` CLI not installed locally; configured in `.github/workflows/ci.yml` `docker` job).
  - Live Render / AWS / Firebase deployment (not deployed; no cloud resources provisioned).

## Required Environment Variables (Production)

- `NODE_ENV=production`
- `PORT=5000`
- `MONGO_URI` (MongoDB Atlas TLS connection string with least-privilege DB user)
- `JWT_SECRET` (256-bit random secret stored in secrets manager)
- `FIREBASE_SERVICE_ACCOUNT` (service account JSON, optional if push disabled)
- `ALERT_CANCEL_WINDOW_MS=60000`
- `ALERT_RETRY_MAX=3`
- `ENABLE_DEMO=false` (ensures `/demo` stays disabled in production)

## Build & Start Commands

- **Build**: `cd backend && npm ci --omit=dev`
- **Start**: `cd backend && node server.js` (or `docker compose up --build -d`)
- **Health/Readiness Probe**: `GET /ready` (returns `200` only when MongoDB `ping()` succeeds)

## Example NGINX Reverse Proxy (AWS EC2 with Socket.IO WebSocket Support)

```nginx
server {
    listen 443 ssl http2;
    server_name api.example.com;

    # Terminate TLS with ACM / Let's Encrypt certificates
    location / {
        proxy_pass http://127.0.0.1:5000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Request-Id $request_id;
        proxy_read_timeout 65s;
    }
}
```

## Mobile Production Base URL

```bash
flutter build apk --release --dart-define=API_BASE_URL=https://your-https-domain/api
```

## Rollback Checklist

1. Keep the prior container image tag or PM2 release directory intact before switching traffic.
2. On error-rate spike or failed `/ready` probe, revert NGINX upstream / target group / container tag to the previous known-good version.
3. Verify `GET /ready` returns `200` and `GET /metrics` shows normal error rates before draining old instances.
