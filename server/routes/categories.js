const express = require('express');
const crypto = require('crypto');
const { all, get, run } = require('../db');
const { requireAuth, requirePerm } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, (_req, res) => {
  res.json(all('SELECT * FROM categories ORDER BY name ASC'));
});

router.post('/', requireAuth, requirePerm('editProducts'), (req, res) => {
  const { name, description = '', image = '/uploads/tiles.jpg' } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Category name is required' });
  const id = 'cat-' + crypto.randomBytes(4).toString('hex');
  run('INSERT INTO categories (id,name,description,image) VALUES (?,?,?,?)', [id, String(name).trim(), String(description), String(image)]);
  res.status(201).json(get('SELECT * FROM categories WHERE id = ?', [id]));
});

router.put('/:id', requireAuth, requirePerm('editProducts'), (req, res) => {
  const existing = get('SELECT * FROM categories WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Category not found' });
  const name = req.body.name !== undefined ? String(req.body.name).trim() : existing.name;
  const description = req.body.description !== undefined ? String(req.body.description) : existing.description;
  const image = req.body.image !== undefined ? String(req.body.image) : existing.image;
  run('UPDATE categories SET name=?, description=?, image=? WHERE id=?', [name, description, image, req.params.id]);
  res.json(get('SELECT * FROM categories WHERE id = ?', [req.params.id]));
});

router.delete('/:id', requireAuth, requirePerm('editProducts'), (req, res) => {
  run('DELETE FROM categories WHERE id = ?', [req.params.id]);
  res.json({ deleted: true });
});

module.exports = router;
