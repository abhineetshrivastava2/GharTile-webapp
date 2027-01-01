const jwt = require('jsonwebtoken');
const { get } = require('../db');

const JWT_SECRET = process.env.JWT_SECRET || 'ghartile-dev-secret-change-in-production';

function signToken(user) {
  return jwt.sign({ sub: user.id, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
}

function serializeUser(row) {
  if (!row) return null;
  let perms = {};
  try { perms = JSON.parse(row.perms_json || '{}'); } catch (e) {}
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    active: Boolean(row.active),
    maxDiscount: Number(row.max_discount) || 0,
    perms
  };
}

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const row = get('SELECT * FROM staff WHERE id = ? AND active = 1', [payload.sub]);
    if (!row) return res.status(401).json({ error: 'Account inactive or not found' });
    req.user = serializeUser(row);
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid or expired session token' });
  }
}

function requirePerm(permKey) {
  return (req, res, next) => {
    if (!req.user || !req.user.perms || !req.user.perms[permKey]) {
      return res.status(403).json({ error: `Permission denied: requires ${permKey}` });
    }
    next();
  };
}

module.exports = { signToken, serializeUser, requireAuth, requirePerm, JWT_SECRET };
