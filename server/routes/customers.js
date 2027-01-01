const express = require('express');
const crypto = require('crypto');
const { all, get, run } = require('../db');
const { requireAuth, requirePerm } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, (_req, res) => {
  res.json(all('SELECT * FROM customers ORDER BY name ASC'));
});

router.post('/', requireAuth, (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.mobile) return res.status(400).json({ error: 'Name and mobile are required' });
  const id = 'c-' + crypto.randomBytes(4).toString('hex');
  run(
    'INSERT INTO customers (id,name,mobile,email,address,gstin) VALUES (?,?,?,?,?,?)',
    [id, String(b.name).trim(), String(b.mobile).trim(), b.email || '', b.address || '', b.gstin || '']
  );
  res.status(201).json(get('SELECT * FROM customers WHERE id = ?', [id]));
});

router.put('/:id', requireAuth, (req, res) => {
  const ex = get('SELECT * FROM customers WHERE id = ?', [req.params.id]);
  if (!ex) return res.status(404).json({ error: 'Customer not found' });
  const b = req.body || {};
  run(
    'UPDATE customers SET name=?, mobile=?, email=?, address=?, gstin=? WHERE id=?',
    [
      b.name !== undefined ? String(b.name).trim() : ex.name,
      b.mobile !== undefined ? String(b.mobile).trim() : ex.mobile,
      b.email !== undefined ? String(b.email) : ex.email,
      b.address !== undefined ? String(b.address) : ex.address,
      b.gstin !== undefined ? String(b.gstin) : ex.gstin,
      req.params.id
    ]
  );
  res.json(get('SELECT * FROM customers WHERE id = ?', [req.params.id]));
});

router.delete('/:id', requireAuth, requirePerm('deleteQuotes'), (req, res) => {
  run('DELETE FROM customers WHERE id = ?', [req.params.id]);
  res.json({ deleted: true });
});

module.exports = router;
