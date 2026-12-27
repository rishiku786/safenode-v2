# SafeNode — Complete Development Guide
## Hackathon Build Guide | Data Miners Team

---

## 📋 Table of Contents
1. System Architecture
2. Prerequisites & Setup
3. Backend Setup
4. AI Detection Module
5. Mobile App Setup
6. Database Design
7. Integration & Testing
8. Deployment
9. Demo Script

---

## 1. SYSTEM ARCHITECTURE

```
┌─────────────────────────────────────────────────────────────┐
│                     SAFENODE SYSTEM                         │
│                                                             │
│  ┌───────────────┐         ┌─────────────────────────────┐  │
│  │  WORKER PHONE │         │      BACKEND SERVER         │  │
│  │               │  HTTPS  │  Node.js + Express          │  │
│  │ Flutter App   │ ──────► │  ┌──────────────────────┐   │  │
│  │               │         │  │  AI Detection Engine │   │  │
│  │ • Accelerom.  │         │  │  Fall  | Inactivity  │   │  │
│  │ • Gyroscope   │         │  └──────────────────────┘   │  │
│  │ • GPS         │         │  ┌──────────────────────┐   │  │
│  │ • Background  │         │  │  Alert Service       │   │  │
│  │   Service     │         │  │  FCM Push Notif.     │   │  │
│  └───────────────┘         │  └──────────────────────┘   │  │
│                            └──────────┬──────────────────┘  │
│                                       │                     │
│                            ┌──────────▼──────────────────┐  │
│                            │   MongoDB Atlas (Cloud DB)  │  │
│                            │   workers | sensorData      │  │
│                            │   alerts  | supervisors     │  │
│                            └─────────────────────────────┘  │
│                                       │ FCM                 │
│  ┌───────────────┐                    ▼                     │
│  │ SUPERVISOR    │        ┌─────────────────────┐           │
│  │    PHONE      │◄───────│  Firebase Cloud Msg │           │
│  │               │  Push  └─────────────────────┘           │
│  │ Receives:     │                                           │
│  │ • Alert type  │                                           │
│  │ • Worker name │                                           │
│  │ • GPS coords  │                                           │
│  │ • Timestamp   │                                           │
│  └───────────────┘                                           │
└─────────────────────────────────────────────────────────────┘
```

### Data Flow
```
Sensor Reading (every 1s)
    → Flutter collects accel/gyro/GPS
    → POST /api/sensors/data with JWT
    → Backend AI Engine analyzes:
        Stage 1: Free-fall? (accel < 3 m/s²)
        Stage 2: Impact?    (accel > 25 m/s² within 500ms)
        Stage 3: Stillness? (accel < 2.5 m/s² for 3s)
    → If fall OR inactivity → create Alert → FCM push to supervisor
    → Supervisor receives: name + GPS + type + timestamp
```

---

## 2. PREREQUISITES & SETUP

### Install Required Tools
```bash
# Node.js (v18+)
https://nodejs.org/en/download

# Flutter SDK
https://docs.flutter.dev/get-started/install

# Android Studio (for emulator)
https://developer.android.com/studio

# MongoDB Compass (optional GUI)
https://www.mongodb.com/try/download/compass

# Git
https://git-scm.com
```

### Accounts to Create (free)
| Service       | URL                          | Purpose                    |
|---------------|------------------------------|----------------------------|
| MongoDB Atlas | mongodb.com/atlas            | Cloud database             |
| Firebase      | firebase.google.com          | Push notifications         |
| Render        | render.com                   | Backend hosting            |

---

## 3. BACKEND SETUP

### Step 1: Project Structure
```
safenode/
├── backend/
│   ├── server.js               ← Entry point
│   ├── package.json
│   ├── .env                    ← Your secrets (never commit!)
│   ├── models/
│   │   └── index.js            ← MongoDB schemas
│   ├── routes/
│   │   ├── auth.js             ← Login/register
│   │   ├── workers.js
│   │   ├── sensors.js          ← Main data endpoint
│   │   ├── alerts.js
│   │   └── supervisors.js
│   ├── ai/
│   │   └── detectionEngine.js  ← Fall + inactivity AI
│   ├── middleware/
│   │   └── auth.js             ← JWT verification
│   └── services/
│       └── notifications.js    ← Firebase FCM
└── mobile/                     ← Flutter app
```

### Step 2: Install & Run Backend
```bash
cd backend
npm install
cp .env.example .env
# Edit .env with your MongoDB URI and secrets

npm run dev        # Development (with auto-reload)
npm start          # Production
```

### Step 3: MongoDB Atlas Setup
1. Go to mongodb.com/atlas → Create free account
2. Create cluster → Choose FREE tier (M0)
3. Database Access → Add user (username + password)
4. Network Access → Add IP: 0.0.0.0/0 (allow all)
5. Connect → Drivers → Copy connection string
6. Paste into .env as MONGO_URI (replace <password>)

### Step 4: Test Your API
```bash
# Register a supervisor
curl -X POST http://localhost:5000/api/auth/supervisor/register \
  -H "Content-Type: application/json" \
  -d '{"name":"Ravi Kumar","email":"ravi@test.com","phone":"9999999999","password":"test123","site":"Mine Block-4"}'

# Register a worker (use supervisor ID from above)
curl -X POST http://localhost:5000/api/auth/worker/register \
  -H "Content-Type: application/json" \
  -d '{"name":"Amit Singh","employeeId":"EMP001","email":"amit@test.com","phone":"8888888888","password":"test123","site":"Mine Block-4","supervisorId":"<SUPERVISOR_ID>"}'

# Login as worker → get token
curl -X POST http://localhost:5000/api/auth/worker/login \
  -H "Content-Type: application/json" \
  -d '{"email":"amit@test.com","password":"test123"}'

# Send a test sensor reading
curl -X POST http://localhost:5000/api/sensors/data \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <YOUR_TOKEN>" \
  -d '{"accel":{"x":1.2,"y":9.5,"z":1.8},"gyro":{"x":0.1,"y":0.1,"z":0.05},"gps":{"lat":28.6139,"lng":77.2090,"accuracy":5}}'
```

---

## 4. AI DETECTION MODULE

### How the 3-Stage Fall Algorithm Works

```
Time →  0ms      200ms     500ms     3700ms
        │         │         │         │
        FREE-FALL  IMPACT    ...       STILLNESS CONFIRMED
        accel↓     accel↑             accel stays low
        < 3 m/s²   > 25 m/s²          < 2.5 m/s² for 3s
                                      → 🚨 FALL ALERT
```

### Threshold Tuning
Edit `backend/ai/detectionEngine.js`:

```js
const THRESHOLDS = {
  FREE_FALL_G:   3.0,    // Lower = more sensitive to weightlessness
  IMPACT_ACCEL:  25.0,   // Lower = detects lighter impacts
  FALL_TIME_WINDOW: 500, // ms between free-fall and impact
  INACTIVITY_WINDOW: 30000,  // 30s → increase for fewer false alerts
};
```

**Calibration Tips:**
- Test with actual phone drops onto mattress
- Adjust FREE_FALL_G if sitting/bending triggers false alerts  
- Adjust IMPACT_ACCEL based on typical work movements
- Increase INACTIVITY_WINDOW to 60s for outdoor workers who rest

### Run Detection Tests
```bash
cd backend
node tests/detection.test.js
# Expected: 6/6 tests pass
```

---

## 5. MOBILE APP SETUP

### Step 1: Flutter Project Init
```bash
# If starting fresh:
flutter create safenode_app
cd safenode_app

# Or use provided code directly:
cd mobile
flutter pub get
```

### Step 2: Configure Backend URL
Edit `lib/services/auth_service.dart`:
```dart
static const String BASE_URL = 'http://10.0.2.2:5000/api';
// ↑ Use 10.0.2.2 for Android emulator (maps to localhost)
// Use your Render URL when deployed: 'https://safenode-api.onrender.com/api'
```

### Step 3: Firebase Setup
1. Go to firebase.google.com → Create project "safenode"
2. Add Android app → package: `com.dataminers.safenode`
3. Download `google-services.json` → place in `android/app/`
4. Enable Cloud Messaging in Firebase Console
5. Get your Server Key → used for FCM notifications

### Step 4: Build & Run
```bash
# Run on connected Android device or emulator
flutter run

# Build release APK for demo
flutter build apk --release
# APK at: build/app/outputs/flutter-apk/app-release.apk
```

### Step 5: Required Permissions (Android)
The AndroidManifest.xml handles these automatically:
- `ACCESS_FINE_LOCATION` — GPS
- `FOREGROUND_SERVICE` — Background monitoring
- `POST_NOTIFICATIONS` — Alert popup

---

## 6. DATABASE DESIGN

### MongoDB Collections

#### workers
```json
{
  "_id": "ObjectId",
  "name": "Amit Singh",
  "employeeId": "EMP001",
  "email": "amit@company.com",
  "phone": "9876543210",
  "password": "<bcrypt_hash>",
  "site": "Mine Block-4",
  "supervisorId": "ObjectId → supervisors",
  "fcmToken": "Firebase device token",
  "isActive": true,
  "lastSeen": "ISODate",
  "createdAt": "ISODate"
}
```

#### supervisors
```json
{
  "_id": "ObjectId",
  "name": "Ravi Kumar",
  "email": "ravi@company.com",
  "phone": "9999999999",
  "password": "<bcrypt_hash>",
  "site": "Mine Block-4",
  "fcmToken": "Firebase device token",
  "createdAt": "ISODate"
}
```

#### sensordatas (time-series)
```json
{
  "_id": "ObjectId",
  "workerId": "ObjectId → workers",
  "timestamp": "ISODate",
  "accel": { "x": 1.2, "y": 9.5, "z": 1.8, "magnitude": 9.72 },
  "gyro":  { "x": 0.1, "y": 0.1, "z": 0.05 },
  "gps":   { "lat": 28.6139, "lng": 77.2090, "accuracy": 5, "altitude": 220 },
  "isFall": false,
  "isInactive": false
}
```

#### alerts
```json
{
  "_id": "ObjectId",
  "workerId": "ObjectId → workers",
  "supervisorId": "ObjectId → supervisors",
  "type": "FALL_DETECTED | INACTIVITY_DETECTED | MANUAL_SOS",
  "status": "SENT | ACKNOWLEDGED | RESOLVED",
  "gps": { "lat": 28.6139, "lng": 77.2090 },
  "timestamp": "ISODate",
  "resolvedAt": "ISODate",
  "notes": "Worker confirmed safe"
}
```

### Recommended MongoDB Indexes
```js
// Add to models/index.js or run in MongoDB Compass
db.sensordatas.createIndex({ workerId: 1, timestamp: -1 })
db.alerts.createIndex({ supervisorId: 1, timestamp: -1 })
db.alerts.createIndex({ workerId: 1, type: 1, timestamp: -1 })
db.workers.createIndex({ supervisorId: 1 })
```

---

## 7. INTEGRATION & TESTING

### End-to-End Test Checklist

```
□ Backend running on port 5000
□ MongoDB connected (check console: ✅ MongoDB connected)
□ Worker registered + can login (get JWT token)
□ POST /api/sensors/data → returns { saved: true }
□ Simulate fall → POST with:
    accel: {x:0.5, y:1.0, z:1.5}  ← free-fall
    then: {x:15, y:20, z:5}        ← impact
    then 4x: {x:0.1, y:0.1, z:0.2} ← stillness
  → Returns { alertTriggered: true }
□ Alert appears in DB: db.alerts.find()
□ Flutter app starts + shows sensor readings
□ SOS button → POST /api/alerts/sos → alert created
□ FCM notification received on supervisor phone
```

### Simulate a Fall via API
```bash
TOKEN="paste_your_worker_token_here"
BASE="http://localhost:5000/api"

# Reading 1: Free-fall phase
curl -X POST $BASE/sensors/data \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"accel":{"x":0.5,"y":1.0,"z":1.5},"gps":{"lat":28.61,"lng":77.20}}'

# Reading 2: Impact (within 500ms = same second for testing)
curl -X POST $BASE/sensors/data \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"accel":{"x":15,"y":20,"z":5},"gps":{"lat":28.61,"lng":77.20}}'

# Readings 3-6: Post-fall stillness
for i in 1 2 3 4 5; do
  curl -X POST $BASE/sensors/data \
    -H "Authorization: Bearer $TOKEN" \
    -H "Content-Type: application/json" \
    -d '{"accel":{"x":0.1,"y":0.2,"z":0.1},"gps":{"lat":28.61,"lng":77.20}}'
  sleep 1
done
```

---

## 8. DEPLOYMENT

### Option A: Render (Recommended — Free Tier)

1. Push your code to GitHub
2. Go to render.com → New Web Service
3. Connect your GitHub repo
4. Settings:
   - **Root Directory:** `backend`
   - **Build Command:** `npm install`
   - **Start Command:** `node server.js`
5. Environment Variables (add in Render dashboard):
   - `MONGO_URI` = your Atlas connection string
   - `JWT_SECRET` = any long random string
   - `FIREBASE_SERVICE_ACCOUNT` = JSON from Firebase (minified)
6. Deploy → get URL like `https://safenode-api.onrender.com`

### Option B: Railway

```bash
npm install -g @railway/cli
railway login
cd backend
railway init
railway up
railway vars set MONGO_URI="..."
railway vars set JWT_SECRET="..."
```

### Option C: AWS (Production)
```bash
# EC2 t2.micro (free tier)
ssh -i key.pem ubuntu@your-ec2-ip

# Install Node.js
curl -fsSL https://deb.nodesource.com/setup_18.x | sudo -E bash -
sudo apt-get install -y nodejs

# Install PM2 (process manager)
npm install -g pm2

# Deploy app
git clone your-repo
cd safenode/backend
npm install
pm2 start server.js --name safenode
pm2 startup  # Auto-start on reboot
```

### Update Flutter App for Production
```dart
// lib/services/auth_service.dart
static const String BASE_URL = 'https://safenode-api.onrender.com/api';
```

### Build Release APK
```bash
cd mobile
flutter build apk --release

# APK location:
# build/app/outputs/flutter-apk/app-release.apk

# Install on demo phone:
adb install build/app/outputs/flutter-apk/app-release.apk
```

---

## 9. DEMO SCRIPT (Hackathon Presentation)

### Setup Before Demo
1. Backend deployed on Render
2. 2 phones: Worker phone + Supervisor phone
3. Both have the app installed
4. Worker logged in, supervisor logged in

### Live Demo Flow (5 minutes)

**Minute 1 — Problem Statement**
- Show the PPT slide with 3 problems
- "Current solutions cost ₹50,000+ per worker. We do it with the phone they already have."

**Minute 2 — Worker App**
- Open app, login as worker
- Show real-time sensor values updating on screen
- "These numbers are the accelerometer — when the phone moves, they change."

**Minute 3 — Fall Simulation**
- "Watch what happens when I simulate a fall"
- Shake phone + drop it (catch before hitting floor)
- Show alert triggered on screen

**Minute 4 — Supervisor Alert**
- Show supervisor phone receives push notification
- "Supervisor gets: worker name, emergency type, GPS coordinates, timestamp"
- Open alert details — show GPS

**Minute 5 — SOS Demo**
- Press the red SOS button on worker phone
- Supervisor instantly gets notification
- "Even if sensors miss it, worker can manually trigger help instantly."

### Key Stats to Mention
- Cost: ₹0 extra hardware (uses existing smartphones)
- Detection time: < 5 seconds from fall to alert
- Range: Works anywhere with internet (no local network needed)
- Accuracy: 3-stage algorithm reduces false positives

---

## 📁 Final File Structure
```
safenode/
├── backend/
│   ├── server.js
│   ├── package.json
│   ├── .env.example
│   ├── render.yaml
│   ├── models/index.js
│   ├── routes/
│   │   ├── auth.js
│   │   ├── workers.js
│   │   ├── sensors.js
│   │   ├── alerts.js
│   │   └── supervisors.js
│   ├── ai/detectionEngine.js    ← Core innovation
│   ├── middleware/auth.js
│   ├── services/notifications.js
│   └── tests/detection.test.js
└── mobile/
    ├── pubspec.yaml
    ├── android/AndroidManifest.xml
    └── lib/
        ├── main.dart
        ├── screens/
        │   ├── login_screen.dart
        │   └── dashboard_screen.dart
        └── services/
            ├── sensor_service.dart
            ├── auth_service.dart
            └── background_service.dart
```
