const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const bcrypt = require('bcryptjs');

const DB_PATH = path.resolve(process.env.DB_PATH || path.join(__dirname, '..', 'data', 'ghartile.db'));
let db = null;

function persist() {
  if (!db) return;
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

function all(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function get(sql, params = []) {
  const rows = all(sql, params);
  return rows.length ? rows[0] : null;
}

function run(sql, params = [], shouldPersist = true) {
  db.run(sql, params);
  if (shouldPersist) persist();
}

function calcQuoteTotals(q) {
  const items = Array.isArray(q && q.items) ? q.items : [];
  let rawSubtotal = 0;
  let itemDiscountTotal = 0;
  const lines = items.map(it => {
    const qtyRaw = Number(it && it.qty);
    const priceRaw = Number(it && it.price);
    const discRaw = Number(it && it.discount);
    const gstRaw = Number(it && it.gst);
    const qty = Number.isFinite(qtyRaw) ? Math.max(0, qtyRaw) : 0;
    const price = Number.isFinite(priceRaw) ? Math.max(0, priceRaw) : 0;
    const discPct = Number.isFinite(discRaw) ? Math.min(100, Math.max(0, discRaw)) : 0;
    const gstPct = Number.isFinite(gstRaw) ? Math.min(100, Math.max(0, gstRaw)) : 0;
    const gross = qty * price;
    const discAmt = gross * (discPct / 100);
    const taxable = gross - discAmt;
    rawSubtotal += gross;
    itemDiscountTotal += discAmt;
    return { ...it, qty, price, discount: discPct, gst: gstPct, gross, discAmt, taxable };
  });

  const afterItemDisc = Math.max(0, rawSubtotal - itemDiscountTotal);
  const extraRaw = Number(q && q.extraDiscountVal);
  const extraVal = Number.isFinite(extraRaw) ? Math.max(0, extraRaw) : 0;
  const extraDiscAmt = (q && q.extraDiscountType) === 'percent'
    ? afterItemDisc * (Math.min(100, extraVal) / 100)
    : Math.min(afterItemDisc, extraVal);

  const taxableTotal = Math.max(0, afterItemDisc - extraDiscAmt);
  const ratio = afterItemDisc > 0 ? taxableTotal / afterItemDisc : 1;
  let gstTotal = 0;
  lines.forEach(lr => {
    const lineTaxable = lr.taxable * ratio;
    const lineGst = lineTaxable * (lr.gst / 100);
    lr.lineGst = Number(lineGst.toFixed(2));
    lr.lineTotal = Number((lineTaxable + lineGst).toFixed(2));
    gstTotal += lineGst;
  });

  const exactGrand = taxableTotal + gstTotal;
  const grandTotal = Math.round(exactGrand);
  const roundOff = Number((grandTotal - exactGrand).toFixed(2));
  const gstTotalRounded = Number(gstTotal.toFixed(2));
  const halfGst = Number((gstTotalRounded / 2).toFixed(2));
  const taxMode = (q && q.taxMode) || 'CGST_SGST';

  return {
    rawSubtotal: Number(rawSubtotal.toFixed(2)),
    itemDiscountTotal: Number(itemDiscountTotal.toFixed(2)),
    extraDiscAmt: Number(extraDiscAmt.toFixed(2)),
    taxableTotal: Number(taxableTotal.toFixed(2)),
    gstTotal: gstTotalRounded,
    cgst: taxMode === 'CGST_SGST' ? halfGst : 0,
    sgst: taxMode === 'CGST_SGST' ? Number((gstTotalRounded - halfGst).toFixed(2)) : 0,
    igst: taxMode === 'IGST' ? gstTotalRounded : 0,
    roundOff,
    grandTotal,
    taxMode,
    lines
  };
}

async function initDB() {
  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    const buf = fs.readFileSync(DB_PATH);
    db = new SQL.Database(buf);
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      image TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      sku TEXT NOT NULL,
      name TEXT NOT NULL,
      category_id TEXT NOT NULL,
      unit TEXT DEFAULT 'Piece',
      price REAL NOT NULL DEFAULT 0,
      gst REAL NOT NULL DEFAULT 18,
      hsn TEXT DEFAULT '',
      stock INTEGER NOT NULL DEFAULT 0,
      image TEXT DEFAULT '',
      notes TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      mobile TEXT NOT NULL,
      email TEXT DEFAULT '',
      address TEXT DEFAULT '',
      gstin TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS staff (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'Sales Staff',
      active INTEGER NOT NULL DEFAULT 1,
      max_discount REAL NOT NULL DEFAULT 10,
      perms_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS quotations (
      id TEXT PRIMARY KEY,
      number TEXT UNIQUE NOT NULL,
      date TEXT NOT NULL,
      valid_until TEXT NOT NULL,
      customer_id TEXT DEFAULT '',
      customer_name TEXT NOT NULL,
      customer_mobile TEXT NOT NULL,
      customer_address TEXT DEFAULT '',
      customer_gstin TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Draft',
      created_by TEXT NOT NULL,
      extra_discount_type TEXT DEFAULT 'percent',
      extra_discount_val REAL DEFAULT 0,
      tax_mode TEXT DEFAULT 'CGST_SGST',
      notes TEXT DEFAULT '',
      items_json TEXT NOT NULL,
      grand_total REAL NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  seedIfEmpty();
  persist();
  return db;
}

function seedIfEmpty() {
  const catCount = get('SELECT COUNT(*) AS cnt FROM categories');
  if (catCount && catCount.cnt > 0) return;

  const cats = [
    ['cat-tiles', 'Tiles', 'Vitrified, porcelain, floor & wall tiles', '/uploads/tiles.jpg'],
    ['cat-grout', 'Grout', 'Cementitious tile joint fillers & sealers', '/uploads/grout.jpg'],
    ['cat-sink', 'Kitchen sink', 'Stainless steel & quartz kitchen sinks', '/uploads/kitchen-sink.jpg'],
    ['cat-epoxy', 'Epoxy Grout', 'Stain-proof two-part epoxy joint grouts', '/uploads/epoxy-grout.jpg'],
    ['cat-tap', 'Tap', 'Mixer faucets, basin taps & shower fittings', '/uploads/tap.jpg'],
    ['cat-adhesive', 'Tiles adhesive', 'Polymer-modified mortars & fixing adhesives', '/uploads/tiles-adhesive.jpg']
  ];
  cats.forEach(c => run('INSERT INTO categories (id,name,description,image) VALUES (?,?,?,?)', c, false));

  const prods = [
    ['p-1', 'TL-CAR-6060', 'Carrara Glossy Vitrified Tile (600×600mm)', 'cat-tiles', 'Box', 980, 18, '6907', 180, '/uploads/tiles.jpg', '16 sq.ft per box, high gloss'],
    ['p-2', 'TL-SAT-1206', 'Calacatta Satin Porcelain Slab (600×1200mm)', 'cat-tiles', 'Sq. Ft', 78, 18, '6907', 1450, '/uploads/tiles.jpg', 'Matte finish, anti-skid'],
    ['p-3', 'GR-WHT-01', 'Premium Cementitious Tile Grout (White 1kg)', 'cat-grout', 'Bag', 110, 18, '3214', 320, '/uploads/grout.jpg', 'Water-resistant polymer formula'],
    ['p-4', 'GR-GRY-05', 'Unsanded Tile Joint Grout (Dove Grey 5kg)', 'cat-grout', 'Bag', 460, 18, '3214', 95, '/uploads/grout.jpg', 'For 1mm to 4mm joints'],
    ['p-5', 'KS-SS304-24', 'Brushed SS 304 Undermount Single Bowl Sink', 'cat-sink', 'Piece', 6450, 18, '7324', 28, '/uploads/kitchen-sink.jpg', '24×18×9 inch with sound pad'],
    ['p-6', 'KS-DBL-37', 'Handmade Quartz Double Bowl Sink + Drainer', 'cat-sink', 'Piece', 11200, 18, '7324', 14, '/uploads/kitchen-sink.jpg', 'Includes waste coupling & basket'],
    ['p-7', 'EP-IVR-1K', '2-Part Stain-Free Epoxy Grout Kit (1kg)', 'cat-epoxy', 'Set', 890, 18, '3214', 74, '/uploads/epoxy-grout.jpg', 'Chemical & moisture proof'],
    ['p-8', 'EP-BLK-5K', 'Commercial Epoxy Grout Bucket (5kg)', 'cat-epoxy', 'Set', 3750, 18, '3214', 22, '/uploads/epoxy-grout.jpg', 'Ideal for bathrooms & kitchens'],
    ['p-9', 'TP-BLK-MX', 'Matte Black & Chrome Single-Lever Basin Mixer', 'cat-tap', 'Piece', 3450, 18, '8481', 42, '/uploads/tap.jpg', 'Brass body, ceramic cartridge'],
    ['p-10', 'TP-SNK-SW', 'Swivel Gooseneck Kitchen Sink Mixer Tap', 'cat-tap', 'Piece', 2850, 18, '8481', 55, '/uploads/tap.jpg', '360° swivel spout, aerator'],
    ['p-11', 'AD-POL-20', 'Polymer-Modified Tile Adhesive (Grey 20kg)', 'cat-adhesive', 'Bag', 495, 18, '3214', 240, '/uploads/tiles-adhesive.jpg', 'High bond strength for floor/wall'],
    ['p-12', 'AD-WHT-20', 'Flex White Marble & Vitrified Adhesive (20kg)', 'cat-adhesive', 'Bag', 820, 18, '3214', 110, '/uploads/tiles-adhesive.jpg', 'Zero slip, exterior & interior']
  ];
  prods.forEach(p => run('INSERT INTO products (id,sku,name,category_id,unit,price,gst,hsn,stock,image,notes) VALUES (?,?,?,?,?,?,?,?,?,?,?)', p, false));

  const customers = [
    ['c-1', 'Rajesh Sharma', '9826145210', 'rajesh.sharma@example.com', 'Plot 14, Shankar Nagar, Raipur, CG 492007', ''],
    ['c-2', 'BuildWell Interiors Pvt Ltd', '9425208841', 'procurement@buildwell.in', '2nd Floor, Ring Road No. 1, Telibandha, Raipur, CG', '22AABCB1234F1Z2'],
    ['c-3', 'Priya Verma', '8871234509', 'priya.v@example.com', 'Avanti Vihar Sector 2, Raipur, CG 492006', ''],
    ['c-4', 'Metro Civil Contractors', '9981102233', 'metro.civil@example.com', 'GE Road, Tatibandh, Raipur, CG 492099', '22AADCM9981E1Z8']
  ];
  customers.forEach(c => run('INSERT INTO customers (id,name,mobile,email,address,gstin) VALUES (?,?,?,?,?,?)', c, false));

  const staffRows = [
    ['st-1', 'Amit Kulkarni', 'amit@ghartile.in', bcrypt.hashSync('admin123', 10), 'Admin', 1, 100, JSON.stringify({ createQuote: true, editProducts: true, deleteQuotes: true, viewReports: true, manageStaff: true, editSettings: true, editPrice: true })],
    ['st-2', 'Neha Agrawal', 'neha@ghartile.in', bcrypt.hashSync('manager123', 10), 'Sales Manager', 1, 20, JSON.stringify({ createQuote: true, editProducts: true, deleteQuotes: true, viewReports: true, manageStaff: false, editSettings: false, editPrice: true })],
    ['st-3', 'Rohan Patel', 'rohan@ghartile.in', bcrypt.hashSync('staff123', 10), 'Sales Staff', 1, 8, JSON.stringify({ createQuote: true, editProducts: false, deleteQuotes: false, viewReports: false, manageStaff: false, editSettings: false, editPrice: false })]
  ];
  staffRows.forEach(s => run('INSERT INTO staff (id,name,email,password_hash,role,active,max_discount,perms_json) VALUES (?,?,?,?,?,?,?,?)', s, false));

  const sampleQuotes = [
    {
      id: 'q-1001', number: 'QT-2026-1001', date: '2026-12-10', validUntil: '2026-12-25',
      customerId: 'c-2', customerName: 'BuildWell Interiors Pvt Ltd', customerMobile: '9425208841',
      customerAddress: '2nd Floor, Ring Road No. 1, Telibandha, Raipur, CG', customerGstin: '22AABCB1234F1Z2',
      status: 'Approved', createdBy: 'st-2', extraDiscountType: 'percent', extraDiscountVal: 5,
      taxMode: 'CGST_SGST', notes: 'Urgent site delivery in 2 batches.',
      items: [
        { productId: 'p-1', name: 'Carrara Glossy Vitrified Tile (600×600mm)', sku: 'TL-CAR-6060', categoryId: 'cat-tiles', unit: 'Box', qty: 65, price: 980, discount: 5, gst: 18 },
        { productId: 'p-11', name: 'Polymer-Modified Tile Adhesive (Grey 20kg)', sku: 'AD-POL-20', categoryId: 'cat-adhesive', unit: 'Bag', qty: 40, price: 495, discount: 0, gst: 18 },
        { productId: 'p-7', name: '2-Part Stain-Free Epoxy Grout Kit (1kg)', sku: 'EP-IVR-1K', categoryId: 'cat-epoxy', unit: 'Set', qty: 12, price: 890, discount: 0, gst: 18 }
      ]
    },
    {
      id: 'q-1002', number: 'QT-2026-1002', date: '2026-12-16', validUntil: '2026-12-31',
      customerId: 'c-1', customerName: 'Rajesh Sharma', customerMobile: '9826145210',
      customerAddress: 'Plot 14, Shankar Nagar, Raipur, CG 492007', customerGstin: '',
      status: 'Sent', createdBy: 'st-3', extraDiscountType: 'flat', extraDiscountVal: 500,
      taxMode: 'CGST_SGST', notes: 'Kitchen renovation package.',
      items: [
        { productId: 'p-5', name: 'Brushed SS 304 Undermount Single Bowl Sink', sku: 'KS-SS304-24', categoryId: 'cat-sink', unit: 'Piece', qty: 1, price: 6450, discount: 0, gst: 18 },
        { productId: 'p-10', name: 'Swivel Gooseneck Kitchen Sink Mixer Tap', sku: 'TP-SNK-SW', categoryId: 'cat-tap', unit: 'Piece', qty: 1, price: 2850, discount: 5, gst: 18 },
        { productId: 'p-3', name: 'Premium Cementitious Tile Grout (White 1kg)', sku: 'GR-WHT-01', categoryId: 'cat-grout', unit: 'Bag', qty: 8, price: 110, discount: 0, gst: 18 }
      ]
    },
    {
      id: 'q-1003', number: 'QT-2026-1003', date: '2026-12-20', validUntil: '2027-01-04',
      customerId: 'c-4', customerName: 'Metro Civil Contractors', customerMobile: '9981102233',
      customerAddress: 'GE Road, Tatibandh, Raipur, CG 492099', customerGstin: '22AADCM9981E1Z8',
      status: 'Approved', createdBy: 'st-1', extraDiscountType: 'percent', extraDiscountVal: 4,
      taxMode: 'CGST_SGST', notes: 'Commercial lobby project.',
      items: [
        { productId: 'p-2', name: 'Calacatta Satin Porcelain Slab (600×1200mm)', sku: 'TL-SAT-1206', categoryId: 'cat-tiles', unit: 'Sq. Ft', qty: 1200, price: 78, discount: 3, gst: 18 },
        { productId: 'p-12', name: 'Flex White Marble & Vitrified Adhesive (20kg)', sku: 'AD-WHT-20', categoryId: 'cat-adhesive', unit: 'Bag', qty: 50, price: 820, discount: 0, gst: 18 },
        { productId: 'p-8', name: 'Commercial Epoxy Grout Bucket (5kg)', sku: 'EP-BLK-5K', categoryId: 'cat-epoxy', unit: 'Set', qty: 6, price: 3750, discount: 5, gst: 18 }
      ]
    }
  ];
  sampleQuotes.forEach(q => {
    const totals = calcQuoteTotals(q);
    run(
      'INSERT INTO quotations (id,number,date,valid_until,customer_id,customer_name,customer_mobile,customer_address,customer_gstin,status,created_by,extra_discount_type,extra_discount_val,tax_mode,notes,items_json,grand_total) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [q.id, q.number, q.date, q.validUntil, q.customerId, q.customerName, q.customerMobile, q.customerAddress, q.customerGstin, q.status, q.createdBy, q.extraDiscountType, q.extraDiscountVal, q.taxMode, q.notes, JSON.stringify(q.items), totals.grandTotal],
      false
    );
  });

  const defaultSettings = {
    companyName: 'Ghartile',
    tagline: 'Tiles, Sanitaryware & Fixing Solutions',
    phone: '+91 98260 00112',
    email: 'sales@ghartile.in',
    address: 'Shop 12–14, Devendra Nagar Main Road, Raipur, Chhattisgarh 492004',
    gstin: '22AABCA4567M1Z5',
    defaultGst: 18,
    taxMode: 'CGST_SGST',
    quotePrefix: 'QT',
    validDays: 15,
    bankDetails: 'HDFC Bank • A/C: 50200012345678 • IFSC: HDFC0000123 • Branch: Raipur Main',
    terms: '1. Prices are valid for the duration mentioned above.\n2. Freight & unloading charges extra unless specified.\n3. Goods once sold will not be taken back without prior approval.\n4. Subject to Raipur jurisdiction.',
    logoDataUrl: '',
    nextQuoteSeq: 1004
  };
  Object.entries(defaultSettings).forEach(([k, v]) => run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [k, String(v)], false));
}

function getSettingsObj() {
  const rows = all('SELECT key, value FROM settings');
  const obj = {};
  rows.forEach(r => { obj[r.key] = r.value; });
  obj.defaultGst = Number(obj.defaultGst || 18);
  obj.validDays = Number(obj.validDays || 15);
  obj.nextQuoteSeq = Number(obj.nextQuoteSeq || 1004);
  return obj;
}

module.exports = { initDB, persist, all, get, run, calcQuoteTotals, getSettingsObj };
