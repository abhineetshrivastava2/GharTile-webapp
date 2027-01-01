const express = require('express');
const crypto = require('crypto');
const { all, get, run, calcQuoteTotals, getSettingsObj } = require('../db');
const { requireAuth, requirePerm } = require('../middleware/auth');

const router = express.Router();

function normalizePhone(mobile) {
  const digits = String(mobile || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function mapQuote(r) {
  let items = [];
  try { items = JSON.parse(r.items_json || '[]'); } catch (e) {}
  return {
    id: r.id,
    number: r.number,
    date: r.date,
    validUntil: r.valid_until,
    customerId: r.customer_id,
    customerName: r.customer_name,
    customerMobile: r.customer_mobile,
    customerAddress: r.customer_address,
    customerGstin: r.customer_gstin,
    status: r.status,
    createdBy: r.created_by,
    extraDiscountType: r.extra_discount_type,
    extraDiscountVal: Number(r.extra_discount_val) || 0,
    taxMode: r.tax_mode,
    notes: r.notes,
    items,
    grandTotal: Number(r.grand_total) || 0
  };
}

function validateItems(items) {
  for (const it of items) {
    const qty = Number(it.qty);
    const price = Number(it.price);
    const disc = Number(it.discount || 0);
    const gst = Number(it.gst || 0);
    if (!Number.isFinite(qty) || qty <= 0) return 'Item quantity must be greater than 0';
    if (!Number.isFinite(price) || price < 0) return 'Item price cannot be negative';
    if (!Number.isFinite(disc) || disc < 0 || disc > 100) return 'Item discount must be between 0% and 100%';
    if (!Number.isFinite(gst) || gst < 0 || gst > 100) return 'Item GST must be between 0% and 100%';
  }
  return null;
}

function enforcePricePerm(user, items, existingItems = []) {
  if (user.perms && user.perms.editPrice) return null;
  for (const it of items) {
    if (!it.productId) continue;
    const prod = get('SELECT price FROM products WHERE id = ?', [it.productId]);
    const prev = existingItems.find(x => x.productId === it.productId);
    const allowedPrice = prev ? Number(prev.price) : (prod ? Number(prod.price) : Number(it.price));
    if (Math.abs(Number(it.price) - allowedPrice) > 0.01) {
      return `Price override is restricted for your role (${user.role})`;
    }
  }
  return null;
}

function enforceDiscountCap(user, body) {
  const maxDisc = Number(user.maxDiscount) || 0;
  const items = Array.isArray(body.items) ? body.items : [];
  let afterItemDisc = 0;
  for (const it of items) {
    const disc = Number(it.discount) || 0;
    if (disc > maxDisc + 0.001) {
      return `Item discount exceeds your role cap of ${maxDisc}%`;
    }
    const gross = (Number(it.qty) || 0) * (Number(it.price) || 0);
    afterItemDisc += gross - gross * (disc / 100);
  }
  const extraVal = Math.max(0, Number(body.extraDiscountVal) || 0);
  if (body.extraDiscountType === 'percent') {
    if (extraVal > maxDisc + 0.001) {
      return `Extra discount exceeds your role cap of ${maxDisc}%`;
    }
  } else if (afterItemDisc > 0 && extraVal > 0) {
    const effPct = (extraVal / afterItemDisc) * 100;
    if (effPct > maxDisc + 0.001) {
      return `Extra flat discount exceeds your role cap of ${maxDisc}%`;
    }
  }
  return null;
}

router.get('/', requireAuth, (_req, res) => {
  res.json(all('SELECT * FROM quotations ORDER BY date DESC, number DESC').map(mapQuote));
});

router.post('/', requireAuth, requirePerm('createQuote'), (req, res) => {
  const b = req.body || {};
  if (!b.customerName || !String(b.customerName).trim() || !b.customerMobile || !String(b.customerMobile).trim()) {
    return res.status(400).json({ error: 'Customer name and mobile are required' });
  }
  if (!Array.isArray(b.items) || !b.items.length) {
    return res.status(400).json({ error: 'At least one quotation item is required' });
  }
  const itemErr = validateItems(b.items);
  if (itemErr) return res.status(400).json({ error: itemErr });

  const priceErr = enforcePricePerm(req.user, b.items);
  if (priceErr) return res.status(403).json({ error: priceErr });

  const capError = enforceDiscountCap(req.user, b);
  if (capError) return res.status(403).json({ error: capError });

  // Server-side guaranteed-unique sequential quote number
  const settings = getSettingsObj();
  const prefix = settings.quotePrefix || 'QT';
  const year = new Date().getFullYear();
  let seq = Number(settings.nextQuoteSeq) || 1001;
  let number = `${prefix}-${year}-${seq}`;
  if (b.number && !get('SELECT id FROM quotations WHERE number = ?', [String(b.number).trim()])) {
    number = String(b.number).trim();
    const m = number.match(/-(\d+)$/);
    if (m && Number(m[1]) >= seq) seq = Number(m[1]) + 1;
  } else {
    while (get('SELECT id FROM quotations WHERE number = ?', [number])) {
      seq += 1;
      number = `${prefix}-${year}-${seq}`;
    }
    seq += 1;
  }
  run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', ['nextQuoteSeq', String(seq)], false);

  // Auto-create customer record if normalized phone is new
  let custId = b.customerId || '';
  if (!custId) {
    const norm = normalizePhone(b.customerMobile);
    const existingCust = all('SELECT * FROM customers').find(c => normalizePhone(c.mobile) === norm);
    if (existingCust) {
      custId = existingCust.id;
    } else {
      custId = 'c-' + crypto.randomBytes(4).toString('hex');
      run('INSERT INTO customers (id,name,mobile,email,address,gstin) VALUES (?,?,?,?,?,?)',
        [custId, String(b.customerName).trim(), String(b.customerMobile).trim(), '', String(b.customerAddress || '').trim(), String(b.customerGstin || '').trim()], false);
    }
  }

  const id = 'q-' + crypto.randomBytes(4).toString('hex');
  const totals = calcQuoteTotals(b);
  const allowedStatuses = ['Draft', 'Sent', 'Approved', 'Rejected'];
  const status = allowedStatuses.includes(b.status) ? b.status : 'Draft';

  run(
    'INSERT INTO quotations (id,number,date,valid_until,customer_id,customer_name,customer_mobile,customer_address,customer_gstin,status,created_by,extra_discount_type,extra_discount_val,tax_mode,notes,items_json,grand_total) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [
      id, number, b.date || new Date().toISOString().slice(0, 10), b.validUntil || new Date().toISOString().slice(0, 10),
      custId, String(b.customerName).trim(), String(b.customerMobile).trim(), String(b.customerAddress || '').trim(), String(b.customerGstin || '').trim(),
      status, req.user.id, b.extraDiscountType === 'flat' ? 'flat' : 'percent', Math.max(0, Number(b.extraDiscountVal) || 0),
      b.taxMode === 'IGST' ? 'IGST' : 'CGST_SGST', String(b.notes || ''), JSON.stringify(totals.lines), totals.grandTotal
    ]
  );
  res.status(201).json(mapQuote(get('SELECT * FROM quotations WHERE id = ?', [id])));
});

router.put('/:id', requireAuth, requirePerm('createQuote'), (req, res) => {
  const ex = get('SELECT * FROM quotations WHERE id = ?', [req.params.id]);
  if (!ex) return res.status(404).json({ error: 'Quotation not found' });
  const existingMapped = mapQuote(ex);
  const b = req.body || {};

  if (b.items !== undefined) {
    if (!Array.isArray(b.items) || !b.items.length) {
      return res.status(400).json({ error: 'At least one quotation item is required' });
    }
    const itemErr = validateItems(b.items);
    if (itemErr) return res.status(400).json({ error: itemErr });

    const priceErr = enforcePricePerm(req.user, b.items, existingMapped.items);
    if (priceErr) return res.status(403).json({ error: priceErr });
  }

  const merged = { ...existingMapped, ...b };
  if (b.items !== undefined || b.extraDiscountVal !== undefined || b.extraDiscountType !== undefined) {
    const capError = enforceDiscountCap(req.user, merged);
    if (capError) return res.status(403).json({ error: capError });
  }

  const allowedStatuses = ['Draft', 'Sent', 'Approved', 'Rejected'];
  const status = allowedStatuses.includes(merged.status) ? merged.status : existingMapped.status;
  const totals = calcQuoteTotals(merged);
  run(
    'UPDATE quotations SET date=?, valid_until=?, customer_id=?, customer_name=?, customer_mobile=?, customer_address=?, customer_gstin=?, status=?, extra_discount_type=?, extra_discount_val=?, tax_mode=?, notes=?, items_json=?, grand_total=? WHERE id=?',
    [
      merged.date, merged.validUntil, merged.customerId || '', String(merged.customerName).trim(), String(merged.customerMobile).trim(),
      String(merged.customerAddress || '').trim(), String(merged.customerGstin || '').trim(), status,
      merged.extraDiscountType === 'flat' ? 'flat' : 'percent', Math.max(0, Number(merged.extraDiscountVal) || 0),
      merged.taxMode === 'IGST' ? 'IGST' : 'CGST_SGST', String(merged.notes || ''), JSON.stringify(totals.lines), totals.grandTotal, req.params.id
    ]
  );
  res.json(mapQuote(get('SELECT * FROM quotations WHERE id = ?', [req.params.id])));
});

router.delete('/:id', requireAuth, requirePerm('deleteQuotes'), (req, res) => {
  run('DELETE FROM quotations WHERE id = ?', [req.params.id]);
  res.json({ deleted: true });
});

module.exports = router;
