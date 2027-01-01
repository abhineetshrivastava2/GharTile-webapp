const express = require('express');
const { all, calcQuoteTotals } = require('../db');
const { requireAuth, requirePerm } = require('../middleware/auth');

const router = express.Router();

router.get('/summary', requireAuth, requirePerm('viewReports'), (req, res) => {
  const statusFilter = req.query.status || 'all';
  const rows = all('SELECT * FROM quotations').filter(r => statusFilter === 'all' || r.status === statusFilter);
  const categories = all('SELECT id, name FROM categories');
  const catName = id => (categories.find(c => c.id === id) || {}).name || 'General';

  let totalValue = 0;
  let totalGst = 0;
  const byCategory = {};
  const byProduct = {};

  rows.forEach(r => {
    let items = [];
    try { items = JSON.parse(r.items_json || '[]'); } catch (e) {}
    const totals = calcQuoteTotals({
      items,
      extraDiscountType: r.extra_discount_type,
      extraDiscountVal: r.extra_discount_val,
      taxMode: r.tax_mode
    });
    totalValue += totals.grandTotal;
    totalGst += totals.gstTotal;
    totals.lines.forEach(ln => {
      const c = catName(ln.categoryId);
      byCategory[c] = (byCategory[c] || 0) + ln.taxable;
      if (!byProduct[ln.name]) byProduct[ln.name] = { name: ln.name, category: c, qty: 0, value: 0 };
      byProduct[ln.name].qty += ln.qty;
      byProduct[ln.name].value += ln.taxable;
    });
  });

  res.json({
    count: rows.length,
    totalValue: Math.round(totalValue),
    avgQuoteSize: rows.length ? Math.round(totalValue / rows.length) : 0,
    totalGst: Math.round(totalGst),
    byCategory,
    topProducts: Object.values(byProduct).sort((a, b) => b.value - a.value).slice(0, 10)
  });
});

module.exports = router;
