// ============================================================
// SafeNode Backend — Node.js + Express + Socket.IO
// Supports graceful shutdown and pending delivery recovery.
// ============================================================

require('dotenv').config();
const http = require('http');
const mongoose = require('mongoose');
const createApp = require('./app');
const { initSocket, closeSocket } = require('./services/socket');
const { recoverPendingAlertDeliveries } = require('./services/alertDelivery');
const { logEvent } = require('./services/metrics');

let shuttingDown = false;

async function gracefulShutdown({ server, signal = 'SIGTERM', exitProcess = true }) {
  if (shuttingDown) return;
  shuttingDown = true;
  logEvent('info', 'server_shutdown_start', { signal });

  try {
    await closeSocket();
    if (server && server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    logEvent('info', 'server_shutdown_complete', { signal });
    if (exitProcess) process.exit(0);
  } catch (err) {
    logEvent('error', 'server_shutdown_error', { signal });
    if (exitProcess) process.exit(1);
  }
}

function startServer() {
  const app = createApp();
  const server = http.createServer(app);
  initSocket(server);

  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/safenode';
  mongoose.connect(mongoUri)
    .then(async () => {
      console.log('✅ MongoDB connected');
      if (process.env.NODE_ENV !== 'test') {
        await recoverPendingAlertDeliveries().catch(() => {});
      }
    })
    .catch(err => console.error('❌ MongoDB error:', err.message));

  const PORT = process.env.PORT || 5000;
  server.listen(PORT, () => console.log(`🚀 SafeNode server running on port ${PORT}`));

  process.once('SIGINT', () => gracefulShutdown({ server, signal: 'SIGINT' }));
  process.once('SIGTERM', () => gracefulShutdown({ server, signal: 'SIGTERM' }));

  return { app, server };
}

if (require.main === module) {
  const { app } = startServer();
  module.exports = app;
} else {
  module.exports = { startServer, gracefulShutdown };
}
