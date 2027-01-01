const express = require('express');
const { getSettingsObj, run } = require('../db');
const { requireAuth, requirePerm } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, (_req, res) => {
  res.json(getSettingsObj());
});

router.put('/', requireAuth, requirePerm('editSettings'), (req, res) => {
  const allowedKeys = ['companyName', 'tagline', 'phone', 'email', 'address', 'gstin', 'defaultGst', 'taxMode', 'quotePrefix', 'validDays', 'bankDetails', 'terms', 'logoDataUrl'];
  const b = req.body || {};
  allowedKeys.forEach(k => {
    if (b[k] !== undefined) {
      run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [k, String(b[k])], false);
    }
  });
  run('SELECT 1', [], true);
  res.json(getSettingsObj());
});

module.exports = router;
