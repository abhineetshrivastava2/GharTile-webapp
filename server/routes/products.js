const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { all, get, run } = require('../db');
const { requireAuth, requirePerm } = require('../middleware/auth');

const router = express.Router();

const uploadDir = path.join(__dirname, '..', '..', 'public', 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || '.jpg';
    const safeExt = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? ext : '.jpg';
    cb(null, 'prod-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex') + safeExt);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowed.includes(file.mimetype)) {
      const err = new Error('Only JPG, PNG, and WebP images are allowed.');
      err.status = 400;
      return cb(err);
    }
    cb(null, true);
  }
});

function mapProduct(r) {
  return {
    id: r.id,
    sku: r.sku,
    name: r.name,
    categoryId: r.category_id,
    unit: r.unit,
    price: Number(r.price),
    gst: Number(r.gst),
    hsn: r.hsn,
    stock: Number(r.stock),
    image: r.image,
    notes: r.notes
  };
}

router.get('/', requireAuth, (_req, res) => {
  res.json(all('SELECT * FROM products ORDER BY name ASC').map(mapProduct));
});

router.post('/upload', requireAuth, requirePerm('editProducts'), upload.single('image'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No image uploaded' });
  res.json({ url: '/uploads/' + req.file.filename });
});

router.post('/', requireAuth, requirePerm('editProducts'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.sku) return res.status(400).json({ error: 'Product name and SKU are required' });
  const id = 'p-' + crypto.randomBytes(4).toString('hex');
  const gstVal = (b.gst !== undefined && b.gst !== '' && Number.isFinite(Number(b.gst))) ? Math.min(100, Math.max(0, Number(b.gst))) : 18;
  const priceVal = Number.isFinite(Number(b.price)) ? Math.max(0, Number(b.price)) : 0;
  const stockVal = Number.isFinite(Number(b.stock)) ? Math.max(0, Math.floor(Number(b.stock))) : 0;
  run(
    'INSERT INTO products (id,sku,name,category_id,unit,price,gst,hsn,stock,image,notes) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [id, String(b.sku).trim(), String(b.name).trim(), b.categoryId || 'cat-tiles', b.unit || 'Piece', priceVal, gstVal, b.hsn || '', stockVal, b.image || '/uploads/tiles.jpg', b.notes || '']
  );
  res.status(201).json(mapProduct(get('SELECT * FROM products WHERE id = ?', [id])));
});

router.put('/:id', requireAuth, requirePerm('editProducts'), (req, res) => {
  const ex = get('SELECT * FROM products WHERE id = ?', [req.params.id]);
  if (!ex) return res.status(404).json({ error: 'Product not found' });
  const b = req.body || {};
  run(
    'UPDATE products SET sku=?, name=?, category_id=?, unit=?, price=?, gst=?, hsn=?, stock=?, image=?, notes=? WHERE id=?',
    [
      b.sku !== undefined ? String(b.sku).trim() : ex.sku,
      b.name !== undefined ? String(b.name).trim() : ex.name,
      b.categoryId || ex.category_id,
      b.unit || ex.unit,
      b.price !== undefined && Number.isFinite(Number(b.price)) ? Math.max(0, Number(b.price)) : ex.price,
      b.gst !== undefined && b.gst !== '' && Number.isFinite(Number(b.gst)) ? Math.min(100, Math.max(0, Number(b.gst))) : ex.gst,
      b.hsn !== undefined ? String(b.hsn) : ex.hsn,
      b.stock !== undefined && Number.isFinite(Number(b.stock)) ? Math.max(0, Math.floor(Number(b.stock))) : ex.stock,
      b.image || ex.image,
      b.notes !== undefined ? String(b.notes) : ex.notes,
      req.params.id
    ]
  );
  res.json(mapProduct(get('SELECT * FROM products WHERE id = ?', [req.params.id])));
});

router.delete('/:id', requireAuth, requirePerm('editProducts'), (req, res) => {
  run('DELETE FROM products WHERE id = ?', [req.params.id]);
  res.json({ deleted: true });
});

module.exports = router;
