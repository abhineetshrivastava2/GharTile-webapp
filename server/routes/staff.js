const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { all, get, run } = require('../db');
const { requireAuth, requirePerm, serializeUser } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, (_req, res) => {
  res.json(all('SELECT * FROM staff ORDER BY name ASC').map(serializeUser));
});

router.post('/', requireAuth, requirePerm('manageStaff'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.email || !b.password) {
    return res.status(400).json({ error: 'Name, email, and password are required' });
  }
  const existing = get('SELECT id FROM staff WHERE LOWER(email) = LOWER(?)', [b.email]);
  if (existing) return res.status(409).json({ error: 'Email already exists' });

  const role = b.role || 'Sales Staff';
  const isAdmin = role === 'Admin';
  const isMgr = role === 'Sales Manager';
  const perms = b.perms || {
    createQuote: true,
    editProducts: isAdmin || isMgr,
    editPrice: isAdmin || isMgr,
    deleteQuotes: isAdmin || isMgr,
    viewReports: isAdmin || isMgr,
    manageStaff: isAdmin,
    editSettings: isAdmin
  };
  const id = 'st-' + crypto.randomBytes(4).toString('hex');
  run(
    'INSERT INTO staff (id,name,email,password_hash,role,active,max_discount,perms_json) VALUES (?,?,?,?,?,?,?,?)',
    [id, String(b.name).trim(), String(b.email).trim().toLowerCase(), bcrypt.hashSync(String(b.password), 10), role, 1, Math.min(100, Math.max(0, Number(b.maxDiscount) || 0)), JSON.stringify(perms)]
  );
  res.status(201).json(serializeUser(get('SELECT * FROM staff WHERE id = ?', [id])));
});

router.put('/:id', requireAuth, requirePerm('manageStaff'), (req, res) => {
  const ex = get('SELECT * FROM staff WHERE id = ?', [req.params.id]);
  if (!ex) return res.status(404).json({ error: 'Staff member not found' });
  const b = req.body || {};
  const permsJson = b.perms ? JSON.stringify(b.perms) : ex.perms_json;
  const maxDisc = b.maxDiscount !== undefined ? Math.min(100, Math.max(0, Number(b.maxDiscount) || 0)) : ex.max_discount;
  const active = b.active !== undefined ? (b.active ? 1 : 0) : ex.active;
  const pwdHash = b.password ? bcrypt.hashSync(String(b.password), 10) : ex.password_hash;

  run(
    'UPDATE staff SET name=?, role=?, active=?, max_discount=?, perms_json=?, password_hash=? WHERE id=?',
    [b.name || ex.name, b.role || ex.role, active, maxDisc, permsJson, pwdHash, req.params.id]
  );
  res.json(serializeUser(get('SELECT * FROM staff WHERE id = ?', [req.params.id])));
});

module.exports = router;
