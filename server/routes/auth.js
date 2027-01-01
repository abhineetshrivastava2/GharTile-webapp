const express = require('express');
const bcrypt = require('bcryptjs');
const { get } = require('../db');
const { signToken, serializeUser, requireAuth } = require('../middleware/auth');

const router = express.Router();

router.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }
  const row = get('SELECT * FROM staff WHERE LOWER(email) = LOWER(?)', [String(email).trim()]);
  if (!row || !row.active) {
    return res.status(401).json({ error: 'Invalid credentials or inactive account' });
  }
  const ok = bcrypt.compareSync(String(password), row.password_hash);
  if (!ok) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  const user = serializeUser(row);
  const token = signToken(user);
  return res.json({ token, user });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

module.exports = router;
