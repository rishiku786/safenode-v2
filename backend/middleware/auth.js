// ============================================================
// SafeNode — JWT Auth Middleware
// ============================================================
const jwt = require('jsonwebtoken');

function getJwtSecret() {
  return process.env.JWT_SECRET || 'safenode_secret_change_in_prod';
}

function verifyJwtToken(token) {
  const decoded = jwt.verify(token, getJwtSecret());
  if (!decoded || !decoded.id || (decoded.role !== 'worker' && decoded.role !== 'supervisor')) {
    throw new Error('Invalid token claims');
  }
  return { id: String(decoded.id), role: decoded.role };
}

function verifyToken(req, res, next) {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string' || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided' });
  }

  const token = header.slice(7).trim();
  if (!token) {
    return res.status(401).json({ error: 'No token provided' });
  }

  try {
    req.user = verifyJwtToken(token);
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

module.exports = { verifyToken, verifyJwtToken, getJwtSecret };
