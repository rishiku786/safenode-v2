// ============================================================
// SafeNode — Push Notification Service (Firebase FCM)
// ============================================================

const admin = require('firebase-admin');

// Initialize Firebase Admin SDK once
let firebaseApp;
let customNotificationHandler = null;

/**
 * Override notification delivery (primarily for isolated test runs).
 * @param {Function|null} handler
 */
function setNotificationHandler(handler) {
  customNotificationHandler = typeof handler === 'function' ? handler : null;
}

function getFirebaseApp() {
  if (process.env.NODE_ENV === 'test') {
    return null;
  }
  if (!firebaseApp && process.env.FIREBASE_SERVICE_ACCOUNT) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    firebaseApp = admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
  }
  return firebaseApp;
}

/**
 * Send push notification to supervisor when alert triggers
 * @param {string} fcmToken - Supervisor's FCM device token
 * @param {object} alertData - Alert details
 */
async function sendAlertNotification(fcmToken, alertData) {
  try {
    if (customNotificationHandler) {
      const result = await customNotificationHandler(fcmToken, alertData);
      return { ok: true, messageId: result || 'mock-fcm' };
    }

    if (process.env.NODE_ENV === 'test') {
      return { ok: false, skipped: true, reason: 'test_mode' };
    }

    const app = getFirebaseApp();
    if (!app) {
      console.warn('Firebase not configured — skipping push notification');
      return { ok: false, skipped: true, reason: 'not_configured' };
    }

    const { workerName, type, gps, alertId, site, timestamp } = alertData;

    const typeLabels = {
      FALL_DETECTED:       '🚨 Fall Detected',
      INACTIVITY_DETECTED: '⚠️ Worker Inactive',
      MANUAL_SOS:          '🆘 SOS Triggered',
      CRASH_DETECTED:      '💥 Crash Detected'
    };

    const message = {
      token: fcmToken,
      notification: {
        title: typeLabels[type] || '⚠️ Safety Alert',
        body: `${workerName} at ${site}${gps ? ` — ${gps.lat.toFixed(4)}, ${gps.lng.toFixed(4)}` : ''}`
      },
      data: {
        alertId: alertId.toString(),
        workerId: alertData.workerId || '',
        type,
        lat:  gps?.lat?.toString()  || '',
        lng:  gps?.lng?.toString()  || '',
        timestamp: timestamp?.toISOString() || new Date().toISOString()
      },
      android: {
        priority: 'high',
        notification: { sound: 'default', channelId: 'safenode_alerts' }
      }
    };

    const response = await admin.messaging().send(message);
    console.log(`✅ FCM notification sent: ${response}`);
    return { ok: true, messageId: response };
  } catch (err) {
    console.error('❌ FCM send error:', err.message);
    return { ok: false, error: err.message || 'FCM send error' };
  }
}

module.exports = { sendAlertNotification, setNotificationHandler };
