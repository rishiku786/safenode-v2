// ============================================================
// SafeNode Backend — Node.js + Express + Socket.IO
// ============================================================

require('dotenv').config();
const http = require('http');
const mongoose = require('mongoose');
const createApp = require('./app');
const { initSocket } = require('./services/socket');

const app = createApp();
const server = http.createServer(app);
initSocket(server);

// ── DB Connection ───────────────────────────────────────────
mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/safenode')
  .then(() => console.log('✅ MongoDB connected'))
  .catch(err => console.error('❌ MongoDB error:', err.message));

// ── Start ───────────────────────────────────────────────────
const PORT = process.env.PORT || 5000;
server.listen(PORT, () => console.log(`🚀 SafeNode server running on port ${PORT}`));

module.exports = app;
