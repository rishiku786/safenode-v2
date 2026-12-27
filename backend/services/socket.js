// ============================================================
// SafeNode — Authenticated Socket.IO Service
// Derives room membership strictly from verified JWT + DB assignment.
// ============================================================

const mongoose = require('mongoose');
const { Server } = require('socket.io');
const { verifyJwtToken } = require('../middleware/auth');
const { Worker, Supervisor, Alert } = require('../models');
const { setGauge } = require('./metrics');

let ioInstance = null;

function supervisorRoom(supervisorId) {
  return `supervisor:${String(supervisorId)}`;
}

function workerRoom(workerId) {
  return `worker:${String(workerId)}`;
}

/**
 * Initialize Socket.IO server on an HTTP server.
 * @param {import('http').Server} httpServer
 * @returns {Server}
 */
function initSocket(httpServer) {
  if (ioInstance) {
    return ioInstance;
  }

  const io = new Server(httpServer, {
    cors: { origin: '*' },
  });

  // Authenticate handshake & verify account exists in DB
  io.use(async (socket, next) => {
    try {
      const authToken = socket.handshake.auth && socket.handshake.auth.token;
      const authHeader = socket.handshake.headers && socket.handshake.headers.authorization;
      let token = null;

      if (typeof authToken === 'string' && authToken.trim()) {
        token = authToken.startsWith('Bearer ') ? authToken.slice(7).trim() : authToken.trim();
      } else if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
        token = authHeader.slice(7).trim();
      }

      if (!token) {
        return next(new Error('Authentication error: token required'));
      }

      const actor = verifyJwtToken(token);

      if (actor.role === 'worker') {
        const worker = await Worker.findById(actor.id).select('_id supervisorId isActive');
        if (!worker || worker.isActive === false) {
          return next(new Error('Authentication error: worker unavailable'));
        }
        socket.data.user = actor;
        socket.data.supervisorId = worker.supervisorId ? String(worker.supervisorId) : null;
      } else if (actor.role === 'supervisor') {
        const sup = await Supervisor.findById(actor.id).select('_id');
        if (!sup) {
          return next(new Error('Authentication error: supervisor unavailable'));
        }
        const assigned = await Worker.find({ supervisorId: actor.id }).select('_id');
        socket.data.user = actor;
        socket.data.assignedWorkers = new Set(assigned.map(w => String(w._id)));
      } else {
        return next(new Error('Authentication error: unsupported role'));
      }

      return next();
    } catch {
      return next(new Error('Authentication error: invalid or expired token'));
    }
  });

  io.on('connection', (socket) => {
    const actor = socket.data.user;
    if (!actor) {
      socket.disconnect(true);
      return;
    }

    // Server-derived room membership only (never trust client-supplied room/admin IDs)
    if (actor.role === 'supervisor') {
      socket.join(supervisorRoom(actor.id));
    } else if (actor.role === 'worker') {
      socket.join(workerRoom(actor.id));
    }
    setGauge('activeSocketConnections', io.engine.clientsCount);

    socket.on('disconnect', () => {
      if (ioInstance) {
        setGauge('activeSocketConnections', ioInstance.engine.clientsCount);
      }
    });

    // Revalidate current assignment on explicit reconnect/sync request
    socket.on('assignment:refresh', async (ack) => {
      try {
        if (actor.role === 'supervisor') {
          const assigned = await Worker.find({ supervisorId: actor.id }).select('_id');
          socket.data.assignedWorkers = new Set(assigned.map(w => String(w._id)));
          if (typeof ack === 'function') {
            ack({ ok: true, workerIds: Array.from(socket.data.assignedWorkers) });
          }
        } else {
          const worker = await Worker.findById(actor.id).select('supervisorId');
          socket.data.supervisorId = worker && worker.supervisorId ? String(worker.supervisorId) : null;
          if (typeof ack === 'function') {
            ack({ ok: true, supervisorId: socket.data.supervisorId });
          }
        }
      } catch {
        if (typeof ack === 'function') ack({ ok: false });
      }
    });

    // Reconcile missed alert updates from durable MongoDB state on reconnect
    socket.on('alerts:sync', async (params, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        const { since, afterId, limit } = params || {};
        const boundedLimit = Number.isInteger(limit) && limit >= 1 && limit <= 200 ? limit : 100;

        let filter;
        if (actor.role === 'supervisor') {
          const assigned = await Worker.find({ supervisorId: actor.id }).select('_id');
          const assignedIds = assigned.map(w => w._id);
          socket.data.assignedWorkers = new Set(assignedIds.map(id => String(id)));
          filter = { supervisorId: actor.id, workerId: { $in: assignedIds } };
        } else {
          filter = { workerId: actor.id };
        }

        if (since) {
          const sinceDate = new Date(since);
          if (Number.isNaN(sinceDate.getTime())) {
            return reply({ ok: false, error: 'Invalid since timestamp' });
          }
          if (afterId && mongoose.Types.ObjectId.isValid(String(afterId))) {
            filter.$or = [
              { updatedAt: { $gt: sinceDate } },
              { updatedAt: sinceDate, _id: { $gt: new mongoose.Types.ObjectId(String(afterId)) } },
            ];
          } else {
            filter.updatedAt = { $gte: sinceDate };
          }
        }

        const alerts = await Alert.find(filter)
          .sort({ updatedAt: 1, _id: 1 })
          .limit(boundedLimit);

        return reply({
          ok: true,
          alerts,
          serverTime: new Date().toISOString(),
        });
      } catch {
        return reply({ ok: false, error: 'Sync failed' });
      }
    });

    // Mark an alert as viewed by assigned supervisor
    socket.on('alert:viewed', async (params, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        if (actor.role !== 'supervisor') {
          return reply({ ok: false, error: 'Forbidden' });
        }
        const alertId = params && params.alertId;
        if (!alertId || !mongoose.Types.ObjectId.isValid(String(alertId))) {
          return reply({ ok: false, error: 'Invalid alertId' });
        }
        const existing = await Alert.findById(alertId);
        if (!existing || String(existing.supervisorId) !== String(actor.id)) {
          return reply({ ok: false, error: 'Forbidden' });
        }
        const worker = await Worker.findById(existing.workerId).select('supervisorId');
        if (!worker || String(worker.supervisorId) !== String(actor.id)) {
          return reply({ ok: false, error: 'Forbidden' });
        }

        const now = new Date();
        const updated = await Alert.findByIdAndUpdate(
          alertId,
          { $set: { viewedAt: existing.viewedAt || now, updatedAt: now }, $inc: { version: 1 } },
          { new: true }
        );

        return reply({
          ok: true,
          alertId: String(updated._id),
          viewedAt: updated.viewedAt,
          version: updated.version,
        });
      } catch {
        return reply({ ok: false, error: 'Failed to mark viewed' });
      }
    });
  });

  ioInstance = io;
  return ioInstance;
}

function getSocketServer() {
  return ioInstance;
}

/**
 * Emit an event strictly to the currently authorized supervisor room
 * (after verifying active assignment on connected supervisor sockets).
 */
function emitToAuthorizedSupervisor(supervisorId, workerId, event, payload) {
  if (!ioInstance || !supervisorId) return;
  const supIdStr = String(supervisorId);
  const workerIdStr = String(workerId);
  const room = ioInstance.sockets.adapter.rooms.get(supervisorRoom(supIdStr));
  if (!room) return;

  for (const socketId of room) {
    const sock = ioInstance.sockets.sockets.get(socketId);
    if (!sock || !sock.data.user || sock.data.user.role !== 'supervisor') continue;
    if (sock.data.assignedWorkers && sock.data.assignedWorkers.has(workerIdStr)) {
      sock.emit(event, payload);
    }
  }
}

function emitToWorker(workerId, event, payload) {
  if (!ioInstance || !workerId) return;
  ioInstance.to(workerRoom(workerId)).emit(event, payload);
}

/**
 * Immediately revoke a worker from a previous supervisor's open sockets
 * and grant to the newly assigned supervisor's open sockets.
 */
function syncAssignmentChange({ previousSupervisorId, newSupervisorId, workerId }) {
  if (!ioInstance) return;
  const workerIdStr = String(workerId);

  if (previousSupervisorId && String(previousSupervisorId) !== String(newSupervisorId)) {
    const oldRoom = ioInstance.sockets.adapter.rooms.get(supervisorRoom(previousSupervisorId));
    if (oldRoom) {
      for (const socketId of oldRoom) {
        const sock = ioInstance.sockets.sockets.get(socketId);
        if (sock && sock.data.assignedWorkers) {
          sock.data.assignedWorkers.delete(workerIdStr);
          sock.emit('assignment:revoked', { workerId: workerIdStr });
        }
      }
    }
  }

  if (newSupervisorId) {
    const newRoom = ioInstance.sockets.adapter.rooms.get(supervisorRoom(newSupervisorId));
    if (newRoom) {
      for (const socketId of newRoom) {
        const sock = ioInstance.sockets.sockets.get(socketId);
        if (sock && sock.data.assignedWorkers) {
          sock.data.assignedWorkers.add(workerIdStr);
          sock.emit('assignment:granted', { workerId: workerIdStr });
        }
      }
    }
  }
}

async function closeSocket() {
  if (ioInstance) {
    await ioInstance.close();
    ioInstance = null;
  }
  setGauge('activeSocketConnections', 0);
}

module.exports = {
  initSocket,
  getSocketServer,
  emitToAuthorizedSupervisor,
  emitToWorker,
  syncAssignmentChange,
  closeSocket,
};
