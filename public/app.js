// Ghartile — Business Dashboard & Quotation Suite
const UNIT_OPTIONS = ['Sq. Ft', 'Box', 'Piece', 'Bag', 'Kg', 'Set'];
const TOKEN_KEY = 'ghartile_session';

let token = '';
try { token = localStorage.getItem(TOKEN_KEY) || ''; } catch (e) {}

let user = null;
let state = {
  categories: [],
  products: [],
  customers: [],
  staff: [],
  quotations: [],
  settings: { companyName: 'Ghartile', taxMode: 'CGST_SGST', defaultGst: 18, quotePrefix: 'QT', validDays: 15 }
};

let currentView = 'dashboard';
let quotesSubMode = 'list';
let builderState = null;
let showMiniPreview = false;
let isLoadingData = false;
let lastRemovedLine = null;
let dragRowIndex = null;
let hasAnimatedKpis = false;

// Command palette state
let paletteItems = [];
let paletteIndex = 0;

// Active WhatsApp share context
let activeWAShare = { quote: null, template: 'new' };

let filters = {
  productCat: 'all',
  productSearch: '',
  quoteStatus: 'all',
  quoteSearch: '',
  customerSearch: '',
  builderCat: 'all',
  builderSearch: '',
  reportStatus: 'all'
};
let activeCharts = [];

async function api(url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  if (!(opts.body instanceof FormData) && opts.body && typeof opts.body !== 'string') {
    headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(url, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && url !== '/api/auth/login') {
      logout();
    }
    throw new Error(data.error || 'Unable to complete request. Please try again.');
  }
  return data;
}

function can(perm) { return !!(user && user.perms && user.perms[perm]); }
function fmtINR(n) { return '₹' + (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function fmtINR0(n) { return '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN'); }
function esc(s) { return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
function todayISO() { return new Date().toISOString().slice(0, 10); }
function addDaysISO(dateStr, days) { const d = new Date(dateStr || todayISO()); d.setDate(d.getDate() + (Number(days) || 15)); return d.toISOString().slice(0, 10); }
function getCategoryName(id) { return (state.categories.find(c => c.id === id) || {}).name || 'General'; }
function getStaffName(id) { return (state.staff.find(s => s.id === id) || {}).name || 'Staff'; }
function isTileCategory(categoryId) {
  const name = getCategoryName(categoryId).toLowerCase();
  return name.includes('tile') && !name.includes('adhesive') && !name.includes('grout');
}

function calcQuoteTotals(q) {
  const items = Array.isArray(q?.items) ? q.items : [];
  let rawSubtotal = 0, itemDiscountTotal = 0;
  const lineResults = items.map(it => {
    const qtyRaw = Number(it?.qty);
    const priceRaw = Number(it?.price);
    const discRaw = Number(it?.discount);
    const gstRaw = Number(it?.gst);
    const qty = Number.isFinite(qtyRaw) ? Math.max(0, qtyRaw) : 0;
    const price = Number.isFinite(priceRaw) ? Math.max(0, priceRaw) : 0;
    const discPct = Number.isFinite(discRaw) ? Math.min(100, Math.max(0, discRaw)) : 0;
    const gstPct = Number.isFinite(gstRaw) ? Math.min(100, Math.max(0, gstRaw)) : 0;
    const gross = qty * price;
    const discAmt = gross * (discPct / 100);
    const taxable = gross - discAmt;
    rawSubtotal += gross;
    itemDiscountTotal += discAmt;
    return { ...it, qty, price, discount: discPct, gst: gstPct, gross, discAmt, taxable, gstPct };
  });
  const afterItemDisc = Math.max(0, rawSubtotal - itemDiscountTotal);
  const extraRaw = Number(q?.extraDiscountVal);
  const extraVal = Number.isFinite(extraRaw) ? Math.max(0, extraRaw) : 0;
  const extraDiscAmt = q?.extraDiscountType === 'percent'
    ? afterItemDisc * (Math.min(100, extraVal) / 100)
    : Math.min(afterItemDisc, extraVal);
  const taxableTotal = Math.max(0, afterItemDisc - extraDiscAmt);
  const ratio = afterItemDisc > 0 ? taxableTotal / afterItemDisc : 1;
  let gstTotal = 0;
  lineResults.forEach(lr => {
    const lineTaxable = lr.taxable * ratio;
    const lineGst = lineTaxable * (lr.gstPct / 100);
    lr.lineGst = Number(lineGst.toFixed(2));
    lr.lineTotal = Number((lineTaxable + lineGst).toFixed(2));
    gstTotal += lineGst;
  });
  const exactGrand = taxableTotal + gstTotal;
  const grandTotal = Math.round(exactGrand);
  const roundOff = Number((grandTotal - exactGrand).toFixed(2));
  const gstTotalRounded = Number(gstTotal.toFixed(2));
  const halfGst = Number((gstTotalRounded / 2).toFixed(2));
  const taxMode = q?.taxMode || state.settings.taxMode || 'CGST_SGST';
  return {
    rawSubtotal: Number(rawSubtotal.toFixed(2)),
    itemDiscountTotal: Number(itemDiscountTotal.toFixed(2)),
    extraDiscAmt: Number(extraDiscAmt.toFixed(2)),
    taxableTotal: Number(taxableTotal.toFixed(2)),
    gstTotal: gstTotalRounded,
    cgst: taxMode === 'CGST_SGST' ? halfGst : 0,
    sgst: taxMode === 'CGST_SGST' ? Number((gstTotalRounded - halfGst).toFixed(2)) : 0,
    igst: taxMode === 'IGST' ? gstTotalRounded : 0,
    roundOff, grandTotal, taxMode, lines: lineResults
  };
}

function stockPill(stock) {
  const n = Number(stock) || 0;
  if (n <= 0) return '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-brand-red border border-red-200">Out of Stock</span>';
  if (n <= 25) return '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">Low Stock</span>';
  return '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">In Stock</span>';
}

/* ==================== TOASTS & MODALS ==================== */
function showToast(msg, type = 'success', action = null) {
  const c = document.getElementById('toast-container');
  const cls = {
    success: 'bg-brand-black text-white border-l-4 border-brand-red',
    error: 'bg-red-700 text-white border-l-4 border-black',
    info: 'bg-white text-zinc-900 border border-zinc-200 border-l-4 border-brand-red shadow-xl'
  };
  const el = document.createElement('div');
  el.className = `pointer-events-auto rounded-xl px-4 py-3 text-sm font-medium shadow-lg flex items-center justify-between gap-3 animate-pop ${cls[type] || cls.success}`;
  const textSpan = document.createElement('span');
  textSpan.textContent = msg;
  el.appendChild(textSpan);

  let timer = null;
  if (action && action.label && typeof action.onClick === 'function') {
    const btn = document.createElement('button');
    btn.className = 'shrink-0 px-2.5 py-1 rounded-lg bg-brand-red hover:bg-brand-redDark text-white text-xs font-bold transition';
    btn.textContent = action.label;
    btn.onclick = () => {
      if (timer) clearTimeout(timer);
      el.remove();
      action.onClick();
    };
    el.appendChild(btn);
  }
  c.appendChild(el);
  timer = setTimeout(() => { el.remove(); }, action ? 5500 : 3200);
}

function openModal(title, bodyHtml, footerHtml = '', maxW = 'max-w-xl') {
  const root = document.getElementById('modal-root');
  document.getElementById('modal-card').className = `bg-white rounded-2xl shadow-2xl border border-zinc-200 w-full ${maxW} max-h-[90vh] flex flex-col overflow-hidden animate-pop`;
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = bodyHtml;
  document.getElementById('modal-footer').innerHTML = footerHtml || `<button onclick="closeModal()" class="px-4 py-2 rounded-lg text-sm font-semibold bg-zinc-200 hover:bg-zinc-300 text-zinc-800 transition">Close</button>`;
  root.classList.remove('hidden');
  root.classList.add('flex');
  if (window.lucide) lucide.createIcons();
}

function closeModal() {
  const root = document.getElementById('modal-root');
  root.classList.add('hidden');
  root.classList.remove('flex');
}

function confirmDialog(title, message, onConfirm, confirmLabel = 'Delete') {
  window._confirmAction = onConfirm;
  openModal(title, `
    <div class="flex items-start gap-3">
      <div class="w-10 h-10 rounded-xl bg-red-50 text-brand-red flex items-center justify-center shrink-0">
        <i data-lucide="alert-triangle" class="w-5 h-5"></i>
      </div>
      <p class="text-sm text-zinc-700 leading-relaxed pt-1">${esc(message)}</p>
    </div>
  `, `
    <button onclick="closeModal()" class="px-4 py-2 rounded-lg text-sm font-semibold bg-zinc-200 hover:bg-zinc-300 text-zinc-800 transition">Cancel</button>
    <button onclick="runConfirmAction()" class="px-4 py-2 rounded-lg text-sm font-semibold bg-brand-red hover:bg-brand-redDark text-white transition">${esc(confirmLabel)}</button>
  `, 'max-w-md');
}

function runConfirmAction() {
  const fn = window._confirmAction;
  window._confirmAction = null;
  closeModal();
  if (typeof fn === 'function') fn();
}

/* ==================== IMAGE LIGHTBOX ==================== */
function openLightbox(src, title = '', subtitle = '') {
  const root = document.getElementById('lightbox-root');
  const img = document.getElementById('lightbox-img');
  const cap = document.getElementById('lightbox-caption');
  img.src = src;
  img.alt = title;
  cap.innerHTML = `<div class="font-bold text-base">${esc(title)}</div>${subtitle ? `<div class="text-xs text-zinc-300 mt-0.5">${esc(subtitle)}</div>` : ''}`;
  root.classList.remove('hidden');
  root.classList.add('flex');
  if (window.lucide) lucide.createIcons();
}

function closeLightbox() {
  const root = document.getElementById('lightbox-root');
  root.classList.add('hidden');
  root.classList.remove('flex');
}

/* ==================== GLOBAL COMMAND PALETTE (Ctrl+K / Cmd+K) ==================== */
function openCommandPalette() {
  if (!user) return;
  const root = document.getElementById('palette-root');
  const input = document.getElementById('palette-input');
  root.classList.remove('hidden');
  root.classList.add('flex');
  input.value = '';
  paletteIndex = 0;
  renderPaletteResults('');
  setTimeout(() => input.focus(), 20);
}

function closeCommandPalette() {
  const root = document.getElementById('palette-root');
  root.classList.add('hidden');
  root.classList.remove('flex');
}

function buildPaletteItems(query) {
  const q = (query || '').trim().toLowerCase();
  const items = [];

  if (!q) {
    items.push({ group: 'Quick Actions', icon: 'plus-circle', title: 'New Quotation', sub: 'Start a fresh GST quotation', action: () => openNewQuote() });
    items.push({ group: 'Quick Actions', icon: 'package', title: 'Browse Products', sub: `${state.products.length} catalogue items`, action: () => navigate('products') });
    items.push({ group: 'Quick Actions', icon: 'file-text', title: 'All Quotations', sub: `${state.quotations.length} saved quotations`, action: () => navigate('quotations', { mode: 'list' }) });
    items.push({ group: 'Quick Actions', icon: 'users', title: 'Customers Directory', sub: `${state.customers.length} customers`, action: () => navigate('customers') });
  }

  state.products
    .filter(p => !q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || getCategoryName(p.categoryId).toLowerCase().includes(q))
    .slice(0, q ? 6 : 4)
    .forEach(p => {
      items.push({
        group: 'Products',
        icon: 'package',
        title: p.name,
        sub: `${p.sku} • ${fmtINR0(p.price)} / ${p.unit} • ${getCategoryName(p.categoryId)}`,
        action: () => {
          filters.productSearch = p.name;
          filters.productCat = 'all';
          navigate('products');
        }
      });
    });

  state.customers
    .filter(c => !q || c.name.toLowerCase().includes(q) || (c.mobile || '').includes(q) || (c.address || '').toLowerCase().includes(q))
    .slice(0, q ? 6 : 3)
    .forEach(c => {
      items.push({
        group: 'Customers',
        icon: 'user-plus',
        title: c.name,
        sub: `${c.mobile} • Click to start a new quotation`,
        action: () => openNewQuote(c.id)
      });
    });

  state.quotations
    .filter(qt => !q || qt.number.toLowerCase().includes(q) || (qt.customerName || '').toLowerCase().includes(q) || (qt.customerMobile || '').includes(q))
    .slice(0, q ? 6 : 3)
    .forEach(qt => {
      const t = calcQuoteTotals(qt);
      items.push({
        group: 'Quotations',
        icon: 'file-text',
        title: `${qt.number} — ${qt.customerName}`,
        sub: `${qt.status} • ${fmtINR0(t.grandTotal)} • ${qt.date}`,
        action: () => editQuote(qt.id)
      });
    });

  return items;
}

function renderPaletteResults(query) {
  const box = document.getElementById('palette-results');
  paletteItems = buildPaletteItems(query);
  if (paletteIndex >= paletteItems.length) paletteIndex = 0;

  if (!paletteItems.length) {
    box.innerHTML = `<div class="py-10 text-center text-sm text-zinc-500">No matches found for "${esc(query)}"</div>`;
    return;
  }

  let html = '';
  let lastGroup = '';
  paletteItems.forEach((it, idx) => {
    if (it.group !== lastGroup) {
      lastGroup = it.group;
      html += `<div class="px-3 pt-2.5 pb-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400">${esc(it.group)}</div>`;
    }
    const active = idx === paletteIndex;
    html += `
      <button type="button" data-idx="${idx}" onclick="selectPaletteItem(${idx})" onmouseenter="paletteIndex=${idx}; highlightPaletteRow();"
        class="palette-row w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition ${active ? 'bg-brand-red text-white' : 'hover:bg-zinc-100 text-zinc-900'}">
        <i data-lucide="${it.icon}" class="w-4 h-4 shrink-0 ${active ? 'text-white' : 'text-zinc-500'}"></i>
        <div class="min-w-0 flex-1">
          <div class="text-sm font-semibold truncate">${esc(it.title)}</div>
          <div class="text-[11px] truncate ${active ? 'text-red-100' : 'text-zinc-500'}">${esc(it.sub)}</div>
        </div>
        <i data-lucide="corner-down-left" class="w-3.5 h-3.5 shrink-0 ${active ? 'text-white/80' : 'text-zinc-300'}"></i>
      </button>`;
  });
  box.innerHTML = html;
  if (window.lucide) lucide.createIcons();
}

function highlightPaletteRow() {
  document.querySelectorAll('.palette-row').forEach((el, idx) => {
    const active = idx === paletteIndex;
    el.classList.toggle('bg-brand-red', active);
    el.classList.toggle('text-white', active);
    el.classList.toggle('hover:bg-zinc-100', !active);
    el.classList.toggle('text-zinc-900', !active);
  });
}

function selectPaletteItem(idx) {
  const item = paletteItems[idx];
  closeCommandPalette();
  if (item && typeof item.action === 'function') item.action();
}

/* Global keyboard listeners */
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    const root = document.getElementById('palette-root');
    if (root.classList.contains('hidden')) openCommandPalette();
    else closeCommandPalette();
    return;
  }
  if (e.key === 'Escape') {
    closeCommandPalette();
    closeLightbox();
    closeModal();
    return;
  }
  const paletteOpen = !document.getElementById('palette-root').classList.contains('hidden');
  if (paletteOpen) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      paletteIndex = (paletteIndex + 1) % Math.max(1, paletteItems.length);
      highlightPaletteRow();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      paletteIndex = (paletteIndex - 1 + paletteItems.length) % Math.max(1, paletteItems.length);
      highlightPaletteRow();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      selectPaletteItem(paletteIndex);
    }
  }
});

document.getElementById('palette-input').addEventListener('input', (e) => {
  paletteIndex = 0;
  renderPaletteResults(e.target.value);
});
document.getElementById('palette-root').addEventListener('click', (e) => {
  if (e.target.id === 'palette-root') closeCommandPalette();
});
document.getElementById('lightbox-root').addEventListener('click', (e) => {
  if (e.target.id === 'lightbox-root') closeLightbox();
});
document.getElementById('modal-root').addEventListener('click', (e) => {
  if (e.target.id === 'modal-root') closeModal();
});

/* ==================== SIDEBAR & AUTH ==================== */
function toggleSidebar(show) {
  document.getElementById('sidebar').classList.toggle('-translate-x-full', !show);
  document.getElementById('sidebar-backdrop').classList.toggle('hidden', !show);
}

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('login-error');
  const btn = document.getElementById('login-btn');
  const card = document.getElementById('login-card');
  const screen = document.getElementById('login-screen');
  errEl.classList.add('hidden');
  if (card) card.classList.remove('login-shake');
  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;
  btn.disabled = true;
  btn.innerHTML = '<span class="inline-flex items-center justify-center gap-2"><span class="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin"></span>Signing in…</span>';
  try {
    const res = await api('/api/auth/login', { method: 'POST', body: { email, password } });
    token = res.token;
    user = res.user;
    try { localStorage.setItem(TOKEN_KEY, token); } catch (err) {}
    hasAnimatedKpis = false;
    if (screen) {
      screen.classList.add('login-exit');
      await new Promise(r => setTimeout(r, 300));
    }
    await bootstrapApp();
    if (screen) screen.classList.remove('login-exit');
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
    if (card) {
      void card.offsetWidth;
      card.classList.add('login-shake');
    }
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign In';
  }
});

function logout() {
  token = ''; user = null;
  try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
  closeCommandPalette();
  closeLightbox();
  closeModal();
  document.getElementById('app-shell').classList.add('hidden');
  document.getElementById('login-screen').classList.remove('hidden');
  const pwd = document.getElementById('login-password');
  if (pwd) pwd.value = '';
}

function renderLoadingSkeleton() {
  const v = document.getElementById('app-view');
  if (!v) return;
  v.innerHTML = `
    <div class="space-y-5">
      <div class="skeleton h-28 w-full rounded-2xl"></div>
      <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div class="skeleton h-28 rounded-2xl"></div>
        <div class="skeleton h-28 rounded-2xl"></div>
        <div class="skeleton h-28 rounded-2xl"></div>
        <div class="skeleton h-28 rounded-2xl"></div>
      </div>
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div class="skeleton lg:col-span-2 h-72 rounded-2xl"></div>
        <div class="skeleton h-72 rounded-2xl"></div>
      </div>
    </div>
  `;
}

async function loadAllData(showSkeleton = false) {
  if (showSkeleton) {
    isLoadingData = true;
    renderLoadingSkeleton();
  }
  try {
    const [categories, products, customers, staff, quotations, settings] = await Promise.all([
      api('/api/categories'),
      api('/api/products'),
      api('/api/customers'),
      api('/api/staff'),
      api('/api/quotations'),
      api('/api/settings')
    ]);
    state = { categories, products, customers, staff, quotations, settings };
  } finally {
    isLoadingData = false;
  }
}

async function bootstrapApp() {
  if (!token) return logout();
  try {
    document.getElementById('login-screen').classList.add('hidden');
    document.getElementById('app-shell').classList.remove('hidden');
    if (!user) {
      renderLoadingSkeleton();
      const me = await api('/api/auth/me');
      user = me.user;
    }
    await loadAllData(true);
    render();
  } catch (e) {
    logout();
  }
}

function updateChrome() {
  if (!user) return;
  const compName = state.settings.companyName || 'Ghartile';
  document.getElementById('sidebar-company-name').textContent = compName;
  document.title = `${compName} — Business Dashboard & Quotation Suite`;
  const logoWrap = document.getElementById('sidebar-logo-wrap');
  if (state.settings.logoDataUrl) {
    logoWrap.innerHTML = `<img src="${esc(state.settings.logoDataUrl)}" alt="Logo" class="w-full h-full object-cover" />`;
  } else {
    logoWrap.innerHTML = `<img src="/logo.svg" alt="${esc(compName)}" class="w-full h-full object-cover" />`;
  }
  document.getElementById('header-tax-mode').textContent = state.settings.taxMode === 'IGST' ? 'GST: IGST' : 'GST: CGST + SGST';
  document.getElementById('active-user-name').textContent = user.name;
  document.getElementById('active-user-role').textContent = user.role;
  document.getElementById('active-discount-cap').textContent = `Max ${user.maxDiscount}%`;
  document.getElementById('header-avatar').textContent = user.name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();

  const quickBtn = document.getElementById('sidebar-quick-quote-btn');
  if (quickBtn) quickBtn.classList.toggle('opacity-50', !can('createQuote'));

  const navDefs = [
    { id: 'dashboard', label: 'Dashboard', icon: 'layout-dashboard', allowed: true },
    { id: 'quotations', label: 'Quotations', icon: 'file-text', allowed: true, badge: state.quotations.length },
    { id: 'products', label: 'Products', icon: 'package', allowed: true, badge: state.products.length },
    { id: 'categories', label: 'Categories', icon: 'grid-2x2', allowed: true, badge: state.categories.length },
    { id: 'customers', label: 'Customers', icon: 'users', allowed: true, badge: state.customers.length },
    { id: 'reports', label: 'Reports', icon: 'bar-chart-3', allowed: can('viewReports') },
    { id: 'staff', label: 'Staff & Access', icon: 'shield-check', allowed: true },
    { id: 'settings', label: 'Settings', icon: 'settings', allowed: true }
  ];
  document.getElementById('sidebar-nav').innerHTML = navDefs.map(item => `
    <button onclick="navigate('${item.id}')" class="nav-item w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm font-medium transition ${currentView === item.id ? 'active' : 'text-zinc-300 hover:bg-zinc-800/80 hover:text-white'} ${item.allowed ? '' : 'opacity-50'}">
      <span class="flex items-center gap-3"><i data-lucide="${item.icon}" class="w-4 h-4"></i><span>${item.label}</span></span>
      ${!item.allowed ? '<i data-lucide="lock" class="w-3.5 h-3.5 text-zinc-500"></i>' : (item.badge !== undefined ? `<span class="text-[11px] px-1.5 py-0.5 rounded-md ${currentView === item.id ? 'bg-white/20 text-white' : 'bg-zinc-800 text-zinc-400'}">${item.badge}</span>` : '')}
    </button>
  `).join('');
}

function navigate(view, opts = {}) {
  if (view === 'reports' && !can('viewReports')) return showToast('Restricted: your role cannot view Reports.', 'error');
  currentView = view;
  if (view === 'quotations' && opts.mode) quotesSubMode = opts.mode;
  if (opts.quoteStatus !== undefined) filters.quoteStatus = opts.quoteStatus;
  if (opts.productCat !== undefined) filters.productCat = opts.productCat;
  toggleSidebar(false);
  render();
}

function ensureDraftBuilder() {
  if (!builderState) {
    const dt = todayISO();
    builderState = {
      id: null,
      number: `${state.settings.quotePrefix || 'QT'}-${new Date().getFullYear()}-${state.settings.nextQuoteSeq || 1004}`,
      date: dt,
      validUntil: addDaysISO(dt, state.settings.validDays || 15),
      customerId: '',
      customerName: '',
      customerMobile: '',
      customerAddress: '',
      customerGstin: '',
      status: 'Draft',
      extraDiscountType: 'percent',
      extraDiscountVal: 0,
      taxMode: state.settings.taxMode || 'CGST_SGST',
      notes: '',
      items: []
    };
  }
}

function openNewQuote(custId = '') {
  if (!can('createQuote')) return showToast('Your role cannot create quotations.', 'error');
  const cust = state.customers.find(c => c.id === custId);
  const dt = todayISO();
  builderState = {
    id: null,
    number: `${state.settings.quotePrefix || 'QT'}-${new Date().getFullYear()}-${state.settings.nextQuoteSeq || 1004}`,
    date: dt,
    validUntil: addDaysISO(dt, state.settings.validDays || 15),
    customerId: cust ? cust.id : '',
    customerName: cust ? cust.name : '',
    customerMobile: cust ? cust.mobile : '',
    customerAddress: cust ? cust.address : '',
    customerGstin: cust ? (cust.gstin || '') : '',
    status: 'Draft',
    extraDiscountType: 'percent',
    extraDiscountVal: 0,
    taxMode: state.settings.taxMode || 'CGST_SGST',
    notes: '',
    items: []
  };
  currentView = 'quotations';
  quotesSubMode = 'builder';
  toggleSidebar(false);
  render();
}

function quickAddProductToDraft(pid) {
  if (!can('createQuote')) return showToast('Your role cannot create quotations.', 'error');
  const p = state.products.find(x => x.id === pid);
  if (!p) return;
  ensureDraftBuilder();
  const ex = builderState.items.find(i => i.productId === pid);
  if (ex) ex.qty = Number(ex.qty) + 1;
  else builderState.items.push({
    productId: p.id, name: p.name, sku: p.sku, categoryId: p.categoryId,
    unit: p.unit, qty: 1, price: p.price, discount: 0, gst: p.gst
  });
  showToast(`Added "${p.name}" to draft quote`, 'success', {
    label: 'Open Quote',
    onClick: () => { currentView = 'quotations'; quotesSubMode = 'builder'; render(); }
  });
}

function destroyCharts() {
  activeCharts.forEach(c => { try { c.destroy(); } catch (e) {} });
  activeCharts = [];
}

function statusBadge(st) {
  const m = {
    Approved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    Sent: 'bg-zinc-900 text-white border-zinc-900',
    Draft: 'bg-zinc-100 text-zinc-700 border-zinc-300',
    Rejected: 'bg-red-50 text-brand-red border-red-200'
  };
  return `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${m[st] || m.Draft}">${esc(st)}</span>`;
}

function animateCounters() {
  document.querySelectorAll('[data-countup]').forEach(el => {
    const target = Number(el.getAttribute('data-countup')) || 0;
    const prefix = el.getAttribute('data-prefix') || '';
    const suffix = el.getAttribute('data-suffix') || '';
    const fmt = el.getAttribute('data-fmt') || 'num';
    if (hasAnimatedKpis && el.dataset.view === 'dashboard') {
      el.textContent = prefix + (fmt === 'inr' ? Math.round(target).toLocaleString('en-IN') : Math.round(target)) + suffix;
      return;
    }
    const duration = 550;
    const start = performance.now();
    function tick(now) {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const val = Math.round(target * eased);
      el.textContent = prefix + (fmt === 'inr' ? val.toLocaleString('en-IN') : val) + suffix;
      if (p < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });
  if (currentView === 'dashboard') hasAnimatedKpis = true;
}

function render() {
  const activeEl = document.activeElement;
  const focusId = activeEl && activeEl.id && ['quote-search', 'product-search', 'customer-search', 'builder-search'].includes(activeEl.id) ? activeEl.id : null;
  const selStart = focusId ? activeEl.selectionStart : null;
  const selEnd = focusId ? activeEl.selectionEnd : null;

  destroyCharts();
  updateChrome();
  const v = document.getElementById('app-view');
  const t = document.getElementById('page-title');
  const s = document.getElementById('page-subtitle');

  if (currentView === 'dashboard') {
    t.textContent = 'Dashboard';
    s.textContent = 'Business overview & quotation summary';
    v.innerHTML = renderDashboard();
    initDashCharts();
    animateCounters();
  } else if (currentView === 'quotations') {
    if (quotesSubMode === 'builder') {
      t.textContent = builderState?.id ? `Edit ${builderState.number}` : 'Create Quotation';
      s.textContent = 'Create and manage GST-compliant customer quotations';
      v.innerHTML = renderBuilder();
    } else {
      t.textContent = 'Quotations';
      s.textContent = 'Manage, export PDF/Excel & share on WhatsApp';
      v.innerHTML = renderQuotesList();
    }
  } else if (currentView === 'products') {
    t.textContent = 'Products';
    s.textContent = 'Catalogue management with product images';
    v.innerHTML = renderProducts();
  } else if (currentView === 'categories') {
    t.textContent = 'Categories';
    s.textContent = 'Organize products by category';
    v.innerHTML = renderCategories();
  } else if (currentView === 'customers') {
    t.textContent = 'Customers';
    s.textContent = 'Customer database & quotation history';
    v.innerHTML = renderCustomers();
  } else if (currentView === 'reports') {
    t.textContent = 'Reports';
    s.textContent = 'Sales performance & quotation analytics';
    v.innerHTML = renderReports();
    initRepCharts();
    animateCounters();
  } else if (currentView === 'staff') {
    t.textContent = 'Staff & Access';
    s.textContent = 'Manage team accounts & role permissions';
    v.innerHTML = renderStaff();
  } else if (currentView === 'settings') {
    t.textContent = 'Settings';
    s.textContent = 'Company details, logo, GST & quotation defaults';
    v.innerHTML = renderSettings();
  }

  if (window.lucide) lucide.createIcons();

  if (focusId) {
    const el = document.getElementById(focusId);
    if (el) {
      el.focus();
      if (typeof selStart === 'number' && typeof selEnd === 'number') {
        try { el.setSelectionRange(selStart, selEnd); } catch (e) {}
      }
    }
  }
}

/* ==================== DASHBOARD ==================== */
function renderDashboard() {
  const totals = state.quotations.map(q => ({ q, t: calcQuoteTotals(q) }));
  const totalVal = totals.reduce((a, x) => a + x.t.grandTotal, 0);
  const approved = totals.filter(x => x.q.status === 'Approved');
  const approvedVal = approved.reduce((a, x) => a + x.t.grandTotal, 0);
  const conv = state.quotations.length ? Math.round((approved.length / state.quotations.length) * 100) : 0;
  const recent = totals.slice(0, 5);

  return `
    <div class="bg-brand-black text-white rounded-2xl p-5 sm:p-6 mb-5 flex flex-col md:flex-row md:items-center justify-between gap-4 border border-zinc-800 relative overflow-hidden">
      <div class="absolute -right-12 -top-12 w-48 h-48 rounded-full bg-brand-red/20 blur-2xl pointer-events-none"></div>
      <div class="relative z-10">
        <div class="text-[11px] font-bold uppercase tracking-wider text-red-400 mb-1">Welcome back, ${esc(user.name)}</div>
        <h2 class="text-lg sm:text-2xl font-bold">${esc(state.settings.companyName || 'Ghartile')} — Sales & Quotations</h2>
        <p class="text-xs sm:text-sm text-zinc-400 mt-1">Track quotations, monitor approvals, and manage your product catalogue from one place.</p>
      </div>
      <button onclick="openNewQuote()" class="relative z-10 bg-brand-red hover:bg-brand-redDark text-white font-semibold text-sm px-5 py-2.5 rounded-xl shrink-0 transition shadow-lg">+ New Quotation</button>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-5">
      <button type="button" onclick="navigate('quotations', { mode: 'list', quoteStatus: 'all' })" class="text-left bg-white hover:border-brand-red p-5 rounded-2xl border border-zinc-200 shadow-sm hover:shadow-md transition flex items-start justify-between group">
        <div>
          <div class="text-xs font-semibold text-zinc-500 uppercase">Total Quoted</div>
          <div class="text-2xl font-extrabold mt-1 text-zinc-950" data-countup="${totalVal}" data-prefix="₹" data-fmt="inr" data-view="dashboard">${fmtINR0(totalVal)}</div>
          <div class="text-xs text-zinc-500 mt-1 group-hover:text-brand-red transition">${state.quotations.length} quotations →</div>
        </div>
        <div class="w-10 h-10 rounded-xl bg-red-50 text-brand-red flex items-center justify-center shrink-0"><i data-lucide="file-text" class="w-5 h-5"></i></div>
      </button>

      <button type="button" onclick="navigate('quotations', { mode: 'list', quoteStatus: 'Approved' })" class="text-left bg-white hover:border-brand-red p-5 rounded-2xl border border-zinc-200 shadow-sm hover:shadow-md transition flex items-start justify-between group">
        <div>
          <div class="text-xs font-semibold text-zinc-500 uppercase">Approved Sales</div>
          <div class="text-2xl font-extrabold mt-1 text-zinc-950" data-countup="${approvedVal}" data-prefix="₹" data-fmt="inr" data-view="dashboard">${fmtINR0(approvedVal)}</div>
          <div class="text-xs text-emerald-600 font-semibold mt-1">${conv}% conversion →</div>
        </div>
        <div class="w-10 h-10 rounded-xl bg-zinc-950 text-white flex items-center justify-center shrink-0"><i data-lucide="trending-up" class="w-5 h-5"></i></div>
      </button>

      <button type="button" onclick="navigate('products', { productCat: 'all' })" class="text-left bg-white hover:border-brand-red p-5 rounded-2xl border border-zinc-200 shadow-sm hover:shadow-md transition flex items-start justify-between group">
        <div>
          <div class="text-xs font-semibold text-zinc-500 uppercase">Products</div>
          <div class="text-2xl font-extrabold mt-1 text-zinc-950" data-countup="${state.products.length}" data-view="dashboard">${state.products.length}</div>
          <div class="text-xs text-zinc-500 mt-1 group-hover:text-brand-red transition">${state.categories.length} categories →</div>
        </div>
        <div class="w-10 h-10 rounded-xl bg-zinc-100 text-zinc-800 flex items-center justify-center shrink-0"><i data-lucide="package" class="w-5 h-5"></i></div>
      </button>

      <button type="button" onclick="navigate('customers')" class="text-left bg-white hover:border-brand-red p-5 rounded-2xl border border-zinc-200 shadow-sm hover:shadow-md transition flex items-start justify-between group">
        <div>
          <div class="text-xs font-semibold text-zinc-500 uppercase">Customers</div>
          <div class="text-2xl font-extrabold mt-1 text-zinc-950" data-countup="${state.customers.length}" data-view="dashboard">${state.customers.length}</div>
          <div class="text-xs text-zinc-500 mt-1 group-hover:text-brand-red transition">Active directory →</div>
        </div>
        <div class="w-10 h-10 rounded-xl bg-red-50 text-brand-red flex items-center justify-center shrink-0"><i data-lucide="users" class="w-5 h-5"></i></div>
      </button>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-3 gap-5 mb-5">
      <div class="lg:col-span-2 bg-white p-5 rounded-2xl border border-zinc-200 shadow-sm min-w-0">
        <div class="flex items-center justify-between mb-3">
          <h3 class="font-bold text-sm text-zinc-900">Quotation Value by Status</h3>
          <span class="text-[11px] text-zinc-400">Click bar to filter</span>
        </div>
        <div class="relative h-64"><canvas id="dash-status-chart" class="cursor-pointer"></canvas></div>
      </div>
      <div class="bg-white p-5 rounded-2xl border border-zinc-200 shadow-sm min-w-0">
        <div class="flex items-center justify-between mb-3">
          <h3 class="font-bold text-sm text-zinc-900">Category Breakdown</h3>
          <span class="text-[11px] text-zinc-400">Click slice to filter</span>
        </div>
        <div class="relative h-64"><canvas id="dash-cat-chart" class="cursor-pointer"></canvas></div>
      </div>
    </div>

    <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm overflow-hidden">
      <div class="px-5 py-4 border-b border-zinc-100 flex items-center justify-between">
        <h3 class="font-bold text-sm text-zinc-900">Recent Quotations</h3>
        <button onclick="navigate('quotations', { mode:'list', quoteStatus:'all' })" class="text-xs font-semibold text-brand-red hover:underline">View all →</button>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-left border-collapse">
          <thead>
            <tr class="bg-zinc-950 text-white text-[11px] uppercase">
              <th class="py-2.5 px-4">Quote #</th>
              <th class="py-2.5 px-4">Customer</th>
              <th class="py-2.5 px-4 text-right">Amount</th>
              <th class="py-2.5 px-4 text-center">Status</th>
              <th class="py-2.5 px-4 text-right">Quick Actions</th>
            </tr>
          </thead>
          <tbody>
            ${recent.map(({ q, t }) => `
              <tr class="border-b border-zinc-100 hover:bg-zinc-50">
                <td class="py-3 px-4 text-sm font-bold whitespace-nowrap">${esc(q.number)}<div class="text-[11px] font-normal text-zinc-500">${esc(q.date)}</div></td>
                <td class="py-3 px-4 text-sm font-semibold">${esc(q.customerName)}<div class="text-[11px] font-normal text-zinc-500">${esc(q.customerMobile)}</div></td>
                <td class="py-3 px-4 text-sm font-bold text-right whitespace-nowrap">${fmtINR0(t.grandTotal)}</td>
                <td class="py-3 px-4 text-center">${statusBadge(q.status)}</td>
                <td class="py-3 px-4 text-right whitespace-nowrap space-x-1">
                  <button onclick="previewQuote('${q.id}')" class="p-1.5 rounded-lg hover:bg-zinc-200 text-zinc-700" title="Preview / Print"><i data-lucide="eye" class="w-4 h-4"></i></button>
                  <button onclick="downloadPDF('${q.id}')" class="p-1.5 rounded-lg hover:bg-red-50 text-brand-red" title="PDF"><i data-lucide="file-down" class="w-4 h-4"></i></button>
                  <button onclick="downloadExcel('${q.id}')" class="p-1.5 rounded-lg hover:bg-emerald-50 text-emerald-700" title="Excel"><i data-lucide="sheet" class="w-4 h-4"></i></button>
                  <button onclick="shareWA('${q.id}')" class="p-1.5 rounded-lg hover:bg-green-50 text-green-600" title="WhatsApp"><i data-lucide="message-circle" class="w-4 h-4"></i></button>
                </td>
              </tr>
            `).join('') || '<tr><td colspan="5" class="py-8 text-center text-sm text-zinc-500">No quotations yet. Create your first quote!</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function initDashCharts() {
  const c1 = document.getElementById('dash-status-chart');
  if (c1 && window.Chart) {
    const sts = ['Approved', 'Sent', 'Draft', 'Rejected'];
    activeCharts.push(new Chart(c1, {
      type: 'bar',
      data: {
        labels: sts,
        datasets: [{
          data: sts.map(st => state.quotations.filter(q => q.status === st).reduce((a, q) => a + calcQuoteTotals(q).grandTotal, 0)),
          backgroundColor: ['#0F0F12', '#DC2626', '#A1A1AA', '#FCA5A5'],
          borderRadius: 8
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        onClick: (_evt, elems) => {
          if (elems && elems.length) {
            const st = sts[elems[0].index];
            navigate('quotations', { mode: 'list', quoteStatus: st });
          }
        }
      }
    }));
  }

  const c2 = document.getElementById('dash-cat-chart');
  if (c2 && window.Chart) {
    const cats = state.categories.slice();
    const map = {};
    cats.forEach(c => map[c.name] = 0);
    state.quotations.forEach(q => q.items.forEach(it => {
      const n = getCategoryName(it.categoryId);
      map[n] = (map[n] || 0) + (Number(it.qty) || 0) * (Number(it.price) || 0);
    }));
    const labels = Object.keys(map);
    activeCharts.push(new Chart(c2, {
      type: 'doughnut',
      data: {
        labels,
        datasets: [{ data: Object.values(map), backgroundColor: ['#DC2626', '#0F0F12', '#52525B', '#EF4444', '#A1A1AA', '#991B1B'] }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '60%',
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } } },
        onClick: (_evt, elems) => {
          if (elems && elems.length) {
            const name = labels[elems[0].index];
            const found = state.categories.find(c => c.name === name);
            if (found) navigate('products', { productCat: found.id });
          }
        }
      }
    }));
  }
}

/* ==================== QUOTATIONS LIST ==================== */
function renderStatusTransitionPills(q) {
  const steps = ['Draft', 'Sent', 'Approved', 'Rejected'];
  return `
    <div class="inline-flex flex-wrap items-center justify-center gap-1">
      ${steps.map(st => {
        const active = q.status === st;
        let cls = 'bg-zinc-100 text-zinc-500 hover:bg-zinc-200 hover:text-zinc-900 border-zinc-200';
        if (active) {
          if (st === 'Approved') cls = 'bg-emerald-600 text-white border-emerald-600 shadow-sm';
          else if (st === 'Sent') cls = 'bg-brand-black text-white border-brand-black shadow-sm';
          else if (st === 'Rejected') cls = 'bg-brand-red text-white border-brand-red shadow-sm';
          else cls = 'bg-zinc-700 text-white border-zinc-700 shadow-sm';
        }
        return `<button type="button" onclick="changeQuoteStatus('${q.id}', '${st}')" class="px-2 py-0.5 rounded-full text-[10px] font-bold border transition ${cls}">${st}</button>`;
      }).join('')}
    </div>
  `;
}

function renderQuotesList() {
  const s = filters.quoteSearch.toLowerCase();
  const list = state.quotations
    .filter(q => filters.quoteStatus === 'all' || q.status === filters.quoteStatus)
    .filter(q => !s || q.number.toLowerCase().includes(s) || q.customerName.toLowerCase().includes(s) || q.customerMobile.includes(s));

  return `
    <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
      <div class="flex gap-2 flex-wrap">
        <input id="quote-search" type="text" value="${esc(filters.quoteSearch)}" oninput="filters.quoteSearch=this.value; render();" placeholder="Search quote #, name, phone…" class="px-3.5 py-2 text-sm bg-white border border-zinc-200 rounded-xl w-64 max-w-full focus:outline-none focus:border-brand-red" />
        <div class="flex gap-1 overflow-x-auto scrollbar-thin">
          ${['all', 'Draft', 'Sent', 'Approved', 'Rejected'].map(st => `
            <button onclick="filters.quoteStatus='${st}'; render();" class="px-3 py-2 rounded-xl text-xs font-semibold whitespace-nowrap border transition ${filters.quoteStatus === st ? 'bg-brand-red text-white border-brand-red' : 'bg-white text-zinc-700 border-zinc-200 hover:bg-zinc-50'}">
              ${st === 'all' ? 'All' : st}
            </button>
          `).join('')}
        </div>
      </div>
      <button onclick="openNewQuote()" class="bg-brand-red hover:bg-brand-redDark text-white text-sm font-semibold px-4 py-2 rounded-xl transition shadow-sm">+ Create Quotation</button>
    </div>
    <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm overflow-x-auto">
      <table class="w-full text-left border-collapse">
        <thead>
          <tr class="bg-zinc-950 text-white text-[11px] uppercase">
            <th class="py-3 px-4">Quote #</th>
            <th class="py-3 px-4">Customer</th>
            <th class="py-3 px-4 hidden md:table-cell">Created By</th>
            <th class="py-3 px-4 text-right">Total</th>
            <th class="py-3 px-4 text-center">Status Transition</th>
            <th class="py-3 px-4 text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${list.map(q => {
            const t = calcQuoteTotals(q);
            return `<tr class="border-b border-zinc-100 hover:bg-zinc-50">
              <td class="py-3 px-4 font-bold text-sm whitespace-nowrap">${esc(q.number)}<div class="text-[11px] font-normal text-zinc-500">${esc(q.date)}</div></td>
              <td class="py-3 px-4 text-sm font-semibold">${esc(q.customerName)}<div class="text-xs font-normal text-zinc-500">${esc(q.customerMobile)}</div></td>
              <td class="py-3 px-4 text-xs text-zinc-600 hidden md:table-cell">${esc(getStaffName(q.createdBy))}</td>
              <td class="py-3 px-4 text-right font-bold text-sm whitespace-nowrap">${fmtINR0(t.grandTotal)}</td>
              <td class="py-3 px-4 text-center">${renderStatusTransitionPills(q)}</td>
              <td class="py-3 px-4 text-right whitespace-nowrap space-x-0.5">
                <button onclick="previewQuote('${q.id}')" class="p-1.5 rounded-lg hover:bg-zinc-200 text-zinc-700" title="Preview / Print"><i data-lucide="eye" class="w-4 h-4"></i></button>
                <button onclick="editQuote('${q.id}')" class="p-1.5 rounded-lg hover:bg-zinc-200 text-zinc-800" title="Edit"><i data-lucide="pencil" class="w-4 h-4"></i></button>
                ${can('createQuote') ? `<button onclick="duplicateQuote('${q.id}')" class="p-1.5 rounded-lg hover:bg-zinc-200 text-zinc-700" title="Duplicate"><i data-lucide="copy" class="w-4 h-4"></i></button>` : ''}
                <button onclick="downloadPDF('${q.id}')" class="p-1.5 rounded-lg hover:bg-red-50 text-brand-red" title="PDF"><i data-lucide="file-down" class="w-4 h-4"></i></button>
                <button onclick="downloadExcel('${q.id}')" class="p-1.5 rounded-lg hover:bg-emerald-50 text-emerald-700" title="Excel"><i data-lucide="sheet" class="w-4 h-4"></i></button>
                <button onclick="shareWA('${q.id}')" class="p-1.5 rounded-lg hover:bg-green-50 text-green-600" title="WhatsApp"><i data-lucide="message-circle" class="w-4 h-4"></i></button>
                ${can('deleteQuotes') ? `<button onclick="deleteQuote('${q.id}')" class="p-1.5 rounded-lg hover:bg-red-50 text-red-600" title="Delete"><i data-lucide="trash-2" class="w-4 h-4"></i></button>` : ''}
              </td>
            </tr>`;
          }).join('') || '<tr><td colspan="6" class="py-10 text-center text-sm text-zinc-500">No quotations found for this filter.</td></tr>'}
        </tbody>
      </table>
    </div>
  `;
}

/* ==================== ENHANCED QUOTATION BUILDER ==================== */
function renderMiniPreviewHtml(q) {
  const t = calcQuoteTotals(q);
  const s = state.settings;
  return `
    <div class="bg-white text-zinc-900 rounded-xl border border-zinc-200 overflow-hidden shadow-inner text-[11px]">
      <div class="bg-brand-black text-white px-3.5 py-2.5 border-b-2 border-brand-red flex justify-between items-start gap-2">
        <div class="min-w-0">
          <div class="font-bold text-xs truncate">${esc(s.companyName || 'Ghartile')}</div>
          <div class="text-[10px] text-zinc-400 truncate">GSTIN: ${esc(s.gstin || '-')}</div>
        </div>
        <div class="text-right shrink-0">
          <div class="text-[9px] text-red-400 font-bold uppercase">Preview</div>
          <div class="font-bold">${esc(q.number)}</div>
        </div>
      </div>
      <div class="p-3 space-y-2.5">
        <div class="bg-zinc-50 rounded-lg p-2 border border-zinc-100">
          <div class="text-[9px] uppercase font-bold text-zinc-400">Bill To</div>
          <div class="font-bold text-zinc-900 truncate">${esc(q.customerName || 'Customer Name')}</div>
          <div class="text-zinc-500 truncate">${esc(q.customerMobile || 'Mobile number')}</div>
          ${q.customerAddress ? `<div class="text-zinc-500 line-clamp-2">${esc(q.customerAddress)}</div>` : ''}
        </div>
        <div class="space-y-1 max-h-36 overflow-y-auto scrollbar-thin">
          ${t.lines.map((l, i) => `
            <div class="flex justify-between gap-2 border-b border-zinc-100 pb-1">
              <div class="min-w-0 flex-1">
                <div class="font-semibold truncate">${i + 1}. ${esc(l.name)}</div>
                <div class="text-[10px] text-zinc-500">${l.qty} ${esc(l.unit)} × ₹${Number(l.price).toFixed(0)}${l.discount ? ` (-${l.discount}%)` : ''}</div>
              </div>
              <div class="font-bold shrink-0">${fmtINR0(l.lineTotal)}</div>
            </div>
          `).join('') || '<div class="text-center text-zinc-400 py-3">No items added yet</div>'}
        </div>
        <div class="border-t border-zinc-200 pt-2 space-y-0.5 text-[10px]">
          <div class="flex justify-between text-zinc-500"><span>Subtotal</span><span>${fmtINR(t.rawSubtotal)}</span></div>
          ${(t.itemDiscountTotal + t.extraDiscAmt) > 0 ? `<div class="flex justify-between text-brand-red"><span>Discounts</span><span>-${fmtINR(t.itemDiscountTotal + t.extraDiscAmt)}</span></div>` : ''}
          <div class="flex justify-between text-zinc-500"><span>${t.taxMode === 'IGST' ? 'IGST' : 'CGST+SGST'}</span><span>${fmtINR(t.gstTotal)}</span></div>
          <div class="flex justify-between text-xs font-extrabold text-zinc-950 pt-1 border-t border-zinc-200"><span>Total</span><span class="text-brand-red">${fmtINR(t.grandTotal)}</span></div>
        </div>
      </div>
    </div>
  `;
}

function updateMiniPreview() {
  const el = document.getElementById('mini-quote-preview');
  if (el && builderState) el.innerHTML = renderMiniPreviewHtml(builderState);
}

function toggleMiniPreview() {
  showMiniPreview = !showMiniPreview;
  render();
}

function renderBuilder() {
  ensureDraftBuilder();
  const b = builderState;
  const calc = calcQuoteTotals(b);
  const s = filters.builderSearch.toLowerCase();
  const prods = state.products
    .filter(p => filters.builderCat === 'all' || p.categoryId === filters.builderCat)
    .filter(p => !s || p.name.toLowerCase().includes(s) || p.sku.toLowerCase().includes(s));

  return `
    <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
      <button onclick="navigate('quotations', {mode:'list'})" class="inline-flex items-center gap-1.5 text-sm font-semibold text-zinc-700 hover:text-zinc-950 transition">← Back to Quotations</button>
      <div class="flex flex-wrap gap-2">
        <button onclick="toggleMiniPreview()" class="inline-flex items-center gap-1.5 bg-white border ${showMiniPreview ? 'border-brand-red text-brand-red' : 'border-zinc-300 text-zinc-700'} hover:bg-zinc-50 text-xs sm:text-sm font-semibold px-3 py-2 rounded-xl transition">
          <i data-lucide="${showMiniPreview ? 'calculator' : 'eye'}" class="w-4 h-4"></i>
          <span>${showMiniPreview ? 'Show Summary' : 'Mini Preview'}</span>
        </button>
        <button onclick="previewQuoteObj(builderState)" class="bg-white border border-zinc-300 hover:bg-zinc-50 text-zinc-900 text-xs sm:text-sm font-semibold px-3.5 py-2 rounded-xl transition">Full Preview</button>
        <button onclick="saveBuilderQuote()" class="bg-brand-red hover:bg-brand-redDark text-white text-xs sm:text-sm font-bold px-4 sm:px-5 py-2 rounded-xl transition shadow-sm">Save Quotation</button>
      </div>
    </div>

    <div class="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
      <div class="xl:col-span-8 space-y-4 min-w-0">
        <!-- Step 1: Customer Details -->
        <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm p-4 sm:p-5 space-y-3">
          <div class="flex flex-wrap justify-between items-center gap-2">
            <h3 class="font-bold text-sm text-zinc-950">1. Customer Details</h3>
            <select onchange="prefillCust(this.value)" class="text-xs border border-zinc-300 rounded-lg px-2.5 py-1.5 bg-zinc-50 max-w-full">
              <option value="">Load saved customer…</option>
              ${state.customers.map(c => `<option value="${c.id}" ${b.customerId === c.id ? 'selected' : ''}>${esc(c.name)} (${esc(c.mobile)})</option>`).join('')}
            </select>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            <div>
              <label class="block text-[11px] font-semibold text-zinc-500 mb-1">Customer Name *</label>
              <input placeholder="Enter full name" value="${esc(b.customerName)}" oninput="builderState.customerName=this.value; updateMiniPreview();" class="w-full px-3 py-2 border border-zinc-300 rounded-xl focus:outline-none focus:border-brand-red" />
            </div>
            <div>
              <label class="block text-[11px] font-semibold text-zinc-500 mb-1">Mobile Number (WhatsApp) *</label>
              <input placeholder="10-digit mobile number" value="${esc(b.customerMobile)}" oninput="builderState.customerMobile=this.value; updateMiniPreview();" class="w-full px-3 py-2 border border-zinc-300 rounded-xl focus:outline-none focus:border-brand-red" />
            </div>
            <div class="sm:col-span-2">
              <label class="block text-[11px] font-semibold text-zinc-500 mb-1">Address</label>
              <input placeholder="Site or billing address" value="${esc(b.customerAddress)}" oninput="builderState.customerAddress=this.value; updateMiniPreview();" class="w-full px-3 py-2 border border-zinc-300 rounded-xl focus:outline-none focus:border-brand-red" />
            </div>
            <div>
              <label class="block text-[11px] font-semibold text-zinc-500 mb-1">Customer GSTIN (optional)</label>
              <input placeholder="e.g. 22AABCB1234F1Z2" value="${esc(b.customerGstin || '')}" oninput="builderState.customerGstin=this.value; updateMiniPreview();" class="w-full px-3 py-2 border border-zinc-300 rounded-xl focus:outline-none focus:border-brand-red" />
            </div>
            <div class="grid grid-cols-2 gap-2">
              <div>
                <label class="block text-[11px] font-semibold text-zinc-500 mb-1">Quote Date</label>
                <input type="date" value="${esc(b.date)}" onchange="builderState.date=this.value; updateMiniPreview();" class="w-full px-2.5 py-2 border border-zinc-300 rounded-xl text-xs" />
              </div>
              <div>
                <label class="block text-[11px] font-semibold text-zinc-500 mb-1">Valid Until</label>
                <input type="date" value="${esc(b.validUntil)}" onchange="builderState.validUntil=this.value; updateMiniPreview();" class="w-full px-2.5 py-2 border border-zinc-300 rounded-xl text-xs" />
              </div>
            </div>
          </div>
        </div>

        <!-- Step 2: Product Catalogue -->
        <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm p-4 sm:p-5">
          <div class="flex flex-wrap justify-between items-center gap-2 mb-3">
            <h3 class="font-bold text-sm text-zinc-950">2. Select Products from Catalogue</h3>
            <input id="builder-search" placeholder="Search name or SKU…" value="${esc(filters.builderSearch)}" oninput="filters.builderSearch=this.value; render();" class="px-3 py-1.5 text-xs border border-zinc-300 rounded-lg focus:outline-none focus:border-brand-red w-full sm:w-52" />
          </div>
          <div class="flex gap-1.5 overflow-x-auto pb-2 mb-2 scrollbar-thin">
            ${[{ id: 'all', name: 'All' }, ...state.categories].map(c => `<button onclick="filters.builderCat='${c.id}'; render();" class="px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition ${filters.builderCat === c.id ? 'bg-brand-red text-white' : 'bg-zinc-100 hover:bg-zinc-200 text-zinc-700'}">${esc(c.name)}</button>`).join('')}
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-60 overflow-y-auto scrollbar-thin pr-1">
            ${prods.map(p => `
              <div class="border border-zinc-200 hover:border-brand-red/60 rounded-xl p-2 flex gap-2.5 items-center transition bg-white">
                <img src="${esc(p.image)}" alt="${esc(p.name)}" onclick="openLightbox('${esc(p.image)}','${esc(p.name)}','${esc(p.sku)} • ${fmtINR0(p.price)} / ${esc(p.unit)}')" class="w-11 h-11 rounded-lg object-cover bg-zinc-100 shrink-0 cursor-zoom-in" />
                <div class="flex-1 min-w-0">
                  <div class="text-xs font-bold truncate text-zinc-900" title="${esc(p.name)}">${esc(p.name)}</div>
                  <div class="text-[11px] text-zinc-500 flex items-center gap-1.5 mt-0.5 flex-wrap">
                    <span class="font-semibold text-zinc-700 tabular-nums">${fmtINR0(p.price)}/${esc(p.unit)}</span>
                    ${stockPill(p.stock)}
                  </div>
                </div>
                <button onclick="addLine('${p.id}')" class="px-2.5 py-1.5 rounded-lg bg-zinc-950 hover:bg-brand-red text-white text-[11px] font-bold shrink-0 transition">+ Add</button>
              </div>
            `).join('') || '<div class="col-span-full py-6 text-center text-xs text-zinc-500">No matching products found.</div>'}
          </div>
        </div>

        <!-- Step 3: Drag-and-Drop Line Items (Desktop/Tablet Table + Mobile Cards) -->
        <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm overflow-hidden">
          <div class="px-4 py-2.5 bg-zinc-50 border-b border-zinc-200 flex items-center justify-between text-[11px] text-zinc-500">
            <span class="font-bold text-zinc-800">Line Items (${calc.lines.length})</span>
            <span class="hidden md:inline">Drag rows to reorder PDF/Excel print order</span>
          </div>

          <!-- Desktop & Tablet Table -->
          <div class="hidden md:block overflow-x-auto">
            <table class="w-full text-left border-collapse text-xs">
              <thead>
                <tr class="bg-zinc-950 text-white uppercase tracking-wide text-[10px]">
                  <th class="py-2.5 px-2 w-7"></th>
                  <th class="py-2.5 px-2">Product</th>
                  <th class="py-2.5 px-2">Qty</th>
                  <th class="py-2.5 px-2">Unit</th>
                  <th class="py-2.5 px-2 text-right">Rate (₹)</th>
                  <th class="py-2.5 px-2 text-center">Disc%</th>
                  <th class="py-2.5 px-2 text-center">GST%</th>
                  <th class="py-2.5 px-3 text-right">Total</th>
                  <th class="py-2.5 px-2 w-8"></th>
                </tr>
              </thead>
              <tbody>
                ${calc.lines.map((it, i) => `
                  <tr draggable="true"
                      ondragstart="onRowDragStart(event, ${i})"
                      ondragover="onRowDragOver(event)"
                      ondragleave="onRowDragLeave(event)"
                      ondrop="onRowDrop(event, ${i})"
                      ondragend="onRowDragEnd(event)"
                      class="drag-row border-b border-zinc-100 hover:bg-zinc-50/70">
                    <td class="py-2.5 px-2 text-zinc-400 cursor-grab active:cursor-grabbing" title="Drag to reorder">
                      <i data-lucide="grip-vertical" class="w-3.5 h-3.5"></i>
                    </td>
                    <td class="py-2.5 px-2 font-semibold text-zinc-900 min-w-[160px]">
                      <div class="leading-snug">${esc(it.name)}</div>
                      <div class="flex items-center gap-2 mt-0.5 flex-wrap">
                        <span class="text-[10px] font-normal text-zinc-400">${esc(it.sku || '')}</span>
                        ${isTileCategory(it.categoryId) ? `<button type="button" onclick="openTileCalc(${i})" class="inline-flex items-center gap-1 text-[10px] font-bold text-brand-red hover:underline"><i data-lucide="calculator" class="w-3 h-3"></i> Tile Calc</button>` : ''}
                      </div>
                    </td>
                    <td class="py-2.5 px-2 whitespace-nowrap">
                      <div class="inline-flex items-center border border-zinc-300 rounded-lg overflow-hidden bg-white">
                        <button type="button" onclick="stepLineQty(${i}, -1)" class="px-1.5 py-1 hover:bg-zinc-100 text-zinc-700 font-bold" aria-label="Decrease quantity">−</button>
                        <input type="number" min="0.1" step="any" value="${it.qty}" onchange="updLine(${i},'qty',this.value)" class="w-11 px-1 py-1 text-center focus:outline-none border-x border-zinc-200 tabular-nums" />
                        <button type="button" onclick="stepLineQty(${i}, 1)" class="px-1.5 py-1 hover:bg-zinc-100 text-zinc-700 font-bold" aria-label="Increase quantity">+</button>
                      </div>
                    </td>
                    <td class="py-2.5 px-2"><select onchange="updLine(${i},'unit',this.value)" class="px-1.5 py-1 border border-zinc-300 rounded-lg bg-white">${UNIT_OPTIONS.map(u => `<option ${it.unit === u ? 'selected' : ''}>${u}</option>`).join('')}</select></td>
                    <td class="py-2.5 px-2 text-right"><input type="number" min="0" step="any" value="${it.price}" ${can('editPrice') ? '' : 'disabled'} onchange="updLine(${i},'price',this.value)" class="w-18 max-w-[74px] px-1.5 py-1 border border-zinc-300 rounded-lg text-right tabular-nums disabled:bg-zinc-100" /></td>
                    <td class="py-2.5 px-2 text-center">
                      <input id="disc-inp-${i}" type="number" min="0" step="any" value="${it.discount}" oninput="checkDiscInline(${i}, this.value)" onchange="updLine(${i},'discount',this.value)" class="w-12 px-1 py-1 border border-zinc-300 rounded-lg text-center tabular-nums" />
                      <div id="disc-warn-${i}" class="hidden text-[9px] font-bold text-brand-red mt-0.5 whitespace-nowrap">Max ${user.maxDiscount}%</div>
                    </td>
                    <td class="py-2.5 px-2 text-center text-zinc-600 tabular-nums">${it.gst}%</td>
                    <td class="py-2.5 px-3 text-right font-bold text-zinc-900 whitespace-nowrap tabular-nums">${fmtINR(it.lineTotal)}</td>
                    <td class="py-2.5 px-2 text-center"><button type="button" onclick="removeLine(${i})" class="text-zinc-400 hover:text-brand-red font-bold p-1" title="Remove item">✕</button></td>
                  </tr>
                `).join('') || '<tr><td colspan="9" class="py-8 text-center text-zinc-500">Add products from the catalogue above to build your quotation.</td></tr>'}
              </tbody>
            </table>
          </div>

          <!-- Mobile Stacked Cards -->
          <div class="md:hidden divide-y divide-zinc-100">
            ${calc.lines.map((it, i) => `
              <div class="p-3.5 space-y-2.5 text-xs">
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0">
                    <div class="font-bold text-zinc-900 leading-snug">${esc(it.name)}</div>
                    <div class="flex items-center gap-2 mt-0.5">
                      <span class="text-[10px] text-zinc-400">${esc(it.sku || '')}</span>
                      ${isTileCategory(it.categoryId) ? `<button type="button" onclick="openTileCalc(${i})" class="inline-flex items-center gap-1 text-[10px] font-bold text-brand-red"><i data-lucide="calculator" class="w-3 h-3"></i> Tile Calc</button>` : ''}
                    </div>
                  </div>
                  <button type="button" onclick="removeLine(${i})" class="text-zinc-400 hover:text-brand-red p-1 shrink-0" title="Remove item">✕</button>
                </div>
                <div class="grid grid-cols-2 gap-2">
                  <div class="flex items-center border border-zinc-300 rounded-lg overflow-hidden bg-white">
                    <button type="button" onclick="stepLineQty(${i}, -1)" class="px-2.5 py-1.5 bg-zinc-50 font-bold">−</button>
                    <input type="number" min="0.1" step="any" value="${it.qty}" onchange="updLine(${i},'qty',this.value)" class="flex-1 min-w-0 px-1 py-1.5 text-center border-x border-zinc-200 tabular-nums" />
                    <button type="button" onclick="stepLineQty(${i}, 1)" class="px-2.5 py-1.5 bg-zinc-50 font-bold">+</button>
                  </div>
                  <select onchange="updLine(${i},'unit',this.value)" class="px-2 py-1.5 border border-zinc-300 rounded-lg bg-white">${UNIT_OPTIONS.map(u => `<option ${it.unit === u ? 'selected' : ''}>${u}</option>`).join('')}</select>
                </div>
                <div class="grid grid-cols-3 gap-2 items-end">
                  <div>
                    <label class="block text-[10px] text-zinc-500 mb-0.5">Rate (₹)</label>
                    <input type="number" min="0" step="any" value="${it.price}" ${can('editPrice') ? '' : 'disabled'} onchange="updLine(${i},'price',this.value)" class="w-full px-2 py-1 border border-zinc-300 rounded-lg text-right tabular-nums disabled:bg-zinc-100" />
                  </div>
                  <div>
                    <label class="block text-[10px] text-zinc-500 mb-0.5">Disc%</label>
                    <input type="number" min="0" step="any" value="${it.discount}" oninput="checkDiscInline(${i}, this.value)" onchange="updLine(${i},'discount',this.value)" class="w-full px-2 py-1 border border-zinc-300 rounded-lg text-center tabular-nums" />
                  </div>
                  <div class="text-right">
                    <div class="text-[10px] text-zinc-500">Total (incl. ${it.gst}% GST)</div>
                    <div class="text-sm font-extrabold text-zinc-950 tabular-nums">${fmtINR(it.lineTotal)}</div>
                  </div>
                </div>
              </div>
            `).join('') || '<div class="py-8 text-center text-zinc-500">Add products from the catalogue above.</div>'}
          </div>
        </div>

        <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm p-4">
          <label class="block text-xs font-bold text-zinc-700 mb-1.5">Notes / Delivery Instructions (optional)</label>
          <textarea rows="2" placeholder="e.g. Delivery within 3 working days, unloading extra…" oninput="builderState.notes=this.value" class="w-full px-3 py-2 text-sm border border-zinc-300 rounded-xl focus:outline-none focus:border-brand-red">${esc(b.notes || '')}</textarea>
        </div>
      </div>

      <!-- Sticky Right Panel (Compact Tabbed: Summary | Live Preview) -->
      <div class="xl:col-span-4 xl:sticky xl:top-20 xl:max-h-[calc(100vh-5.5rem)] xl:overflow-y-auto scrollbar-thin">
        <div class="bg-brand-black text-white rounded-2xl p-4 sm:p-5 border border-zinc-800 shadow-xl space-y-3">
          <!-- Segmented Switch -->
          <div class="grid grid-cols-2 gap-1 bg-zinc-900 p-1 rounded-xl border border-zinc-800">
            <button type="button" onclick="showMiniPreview=false; render();" class="py-1.5 rounded-lg text-xs font-bold transition ${!showMiniPreview ? 'bg-brand-red text-white shadow' : 'text-zinc-400 hover:text-white'}">Summary</button>
            <button type="button" onclick="showMiniPreview=true; render();" class="py-1.5 rounded-lg text-xs font-bold transition ${showMiniPreview ? 'bg-brand-red text-white shadow' : 'text-zinc-400 hover:text-white'}">Live Preview</button>
          </div>

          ${!showMiniPreview ? `
            <div class="flex justify-between items-center pt-0.5">
              <div>
                <h3 class="font-bold text-sm">3. Quotation Summary</h3>
                <div class="text-[11px] text-zinc-400">Quote #: <span class="text-white font-semibold">${esc(b.number)}</span></div>
              </div>
              <select onchange="builderState.taxMode=this.value; render();" class="bg-zinc-900 border border-zinc-700 text-[11px] rounded-lg px-2 py-1 text-white">
                <option value="CGST_SGST" ${calc.taxMode === 'CGST_SGST' ? 'selected' : ''}>CGST + SGST</option>
                <option value="IGST" ${calc.taxMode === 'IGST' ? 'selected' : ''}>IGST</option>
              </select>
            </div>

            <div class="bg-zinc-900/90 border border-zinc-800 rounded-xl p-2.5 space-y-1.5">
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-semibold text-zinc-400">Extra Overall Discount</span>
                <span id="extra-disc-warn" class="text-[10px] text-zinc-500">Max ${user.maxDiscount}%</span>
              </div>
              <div class="flex gap-2">
                <select onchange="builderState.extraDiscountType=this.value; render();" class="bg-zinc-950 border border-zinc-700 text-xs rounded-lg px-2 py-1.5 text-white">
                  <option value="percent" ${b.extraDiscountType === 'percent' ? 'selected' : ''}>%</option>
                  <option value="flat" ${b.extraDiscountType === 'flat' ? 'selected' : ''}>₹ Flat</option>
                </select>
                <input type="number" min="0" step="any" value="${b.extraDiscountVal || 0}" oninput="checkExtraDiscInline(this.value)" onchange="updExtraDisc(this.value)" class="flex-1 bg-zinc-950 border border-zinc-700 text-xs rounded-lg px-2.5 py-1.5 text-white text-right tabular-nums" />
              </div>
            </div>

            <div class="text-xs sm:text-sm space-y-1.5 border-b border-zinc-800 pb-2.5 tabular-nums">
              <div class="flex justify-between text-zinc-300"><span>Subtotal</span><span>${fmtINR(calc.rawSubtotal)}</span></div>
              <div class="flex justify-between text-red-400"><span>Item Discounts</span><span>-${fmtINR(calc.itemDiscountTotal)}</span></div>
              ${calc.extraDiscAmt > 0 ? `<div class="flex justify-between text-red-400"><span>Extra Discount</span><span>-${fmtINR(calc.extraDiscAmt)}</span></div>` : ''}
              <div class="flex justify-between text-zinc-300"><span>Taxable Amount</span><span>${fmtINR(calc.taxableTotal)}</span></div>
              ${calc.taxMode === 'IGST'
                ? `<div class="flex justify-between text-zinc-300"><span>IGST</span><span>${fmtINR(calc.igst)}</span></div>`
                : `<div class="flex justify-between text-zinc-300"><span>CGST</span><span>${fmtINR(calc.cgst)}</span></div>
                   <div class="flex justify-between text-zinc-300"><span>SGST</span><span>${fmtINR(calc.sgst)}</span></div>`}
              <div class="flex justify-between text-zinc-500 text-xs"><span>Round Off</span><span>${fmtINR(calc.roundOff)}</span></div>
            </div>

            <div class="flex justify-between items-baseline">
              <span class="text-xs text-zinc-400 uppercase font-semibold">Grand Total</span>
              <span class="text-2xl font-extrabold tabular-nums">${fmtINR(calc.grandTotal)}</span>
            </div>
          ` : `
            <div id="mini-quote-preview" class="animate-pop">${renderMiniPreviewHtml(b)}</div>
          `}

          <div class="space-y-2 pt-1">
            <button onclick="saveBuilderQuote()" class="w-full py-2.5 rounded-xl bg-brand-red hover:bg-brand-redDark font-bold text-sm transition">Save Quotation</button>
            <div class="grid grid-cols-2 gap-2">
              <button onclick="downloadPDFObj(builderState)" class="py-2 rounded-xl bg-white hover:bg-zinc-100 text-zinc-950 font-bold text-xs transition">Download PDF</button>
              <button onclick="downloadExcelObj(builderState)" class="py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-white font-bold text-xs border border-zinc-700 transition">Export Excel</button>
            </div>
            <button onclick="shareWAObj(builderState)" class="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs transition">Share on WhatsApp</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

/* Drag-and-drop row reordering */
function onRowDragStart(e, idx) {
  dragRowIndex = idx;
  e.currentTarget.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
}
function onRowDragOver(e) {
  e.preventDefault();
  e.currentTarget.classList.add('drag-over');
}
function onRowDragLeave(e) {
  e.currentTarget.classList.remove('drag-over');
}
function onRowDrop(e, targetIdx) {
  e.preventDefault();
  e.currentTarget.classList.remove('drag-over');
  if (dragRowIndex === null || dragRowIndex === targetIdx) return;
  const moved = builderState.items.splice(dragRowIndex, 1)[0];
  builderState.items.splice(targetIdx, 0, moved);
  dragRowIndex = null;
  showToast('Line item order updated', 'info');
  render();
}
function onRowDragEnd(e) {
  e.currentTarget.classList.remove('dragging');
  dragRowIndex = null;
}

/* Tile Area Calculator modal */
function openTileCalc(idx) {
  const it = builderState?.items?.[idx];
  if (!it) return;
  openModal('Tile Area Calculator', `
    <div class="space-y-4 text-sm">
      <div class="p-3 rounded-xl bg-zinc-50 border border-zinc-200">
        <div class="text-xs text-zinc-500">Applying to:</div>
        <div class="font-bold text-zinc-900">${esc(it.name)}</div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-xs font-semibold text-zinc-600 mb-1">Room Length (ft)</label>
          <input id="tc-len" type="number" min="0.1" step="any" value="12" oninput="recalcTileArea()" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-zinc-600 mb-1">Room Width (ft)</label>
          <input id="tc-wid" type="number" min="0.1" step="any" value="10" oninput="recalcTileArea()" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" />
        </div>
      </div>
      <div>
        <label class="block text-xs font-semibold text-zinc-600 mb-1.5">Wastage Allowance</label>
        <div class="grid grid-cols-3 gap-2">
          ${[0, 5, 10].map(w => `<button type="button" onclick="setTileWastage(${w})" data-wastage="${w}" class="tc-w-btn py-2 rounded-xl border text-xs font-bold transition ${w === 10 ? 'bg-brand-red text-white border-brand-red' : 'bg-white text-zinc-700 border-zinc-300'}">${w}%</button>`).join('')}
        </div>
      </div>
      <div>
        <label class="block text-xs font-semibold text-zinc-600 mb-1">Coverage per Box (Sq. Ft)</label>
        <input id="tc-cov" type="number" min="1" step="any" value="16" oninput="recalcTileArea()" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" />
      </div>
      <div id="tc-result" class="p-4 rounded-xl bg-brand-black text-white flex justify-between items-center"></div>
    </div>
  `, `
    <button onclick="closeModal()" class="px-4 py-2 rounded-lg bg-zinc-200 text-sm font-semibold">Cancel</button>
    <button onclick="applyTileCalc(${idx}, 'Sq. Ft')" class="px-4 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 text-white text-sm font-semibold">Fill Sq. Ft</button>
    <button onclick="applyTileCalc(${idx}, 'Box')" class="px-4 py-2 rounded-lg bg-brand-red hover:bg-brand-redDark text-white text-sm font-semibold">Fill Boxes</button>
  `, 'max-w-md');
  window._tcWastage = 10;
  recalcTileArea();
}

function setTileWastage(w) {
  window._tcWastage = w;
  document.querySelectorAll('.tc-w-btn').forEach(btn => {
    const active = Number(btn.getAttribute('data-wastage')) === w;
    btn.className = `tc-w-btn py-2 rounded-xl border text-xs font-bold transition ${active ? 'bg-brand-red text-white border-brand-red' : 'bg-white text-zinc-700 border-zinc-300'}`;
  });
  recalcTileArea();
}

function recalcTileArea() {
  const len = Math.max(0, Number(document.getElementById('tc-len')?.value) || 0);
  const wid = Math.max(0, Number(document.getElementById('tc-wid')?.value) || 0);
  const cov = Math.max(0.1, Number(document.getElementById('tc-cov')?.value) || 16);
  const wastage = Number(window._tcWastage) || 0;
  const totalSqft = Math.ceil(len * wid * (1 + wastage / 100));
  const boxes = Math.ceil(totalSqft / cov);
  window._tcSqft = totalSqft;
  window._tcBoxes = boxes;
  const el = document.getElementById('tc-result');
  if (el) {
    el.innerHTML = `
      <div><div class="text-[10px] text-zinc-400 uppercase">Total Area (+${wastage}%)</div><div class="text-xl font-extrabold">${totalSqft} <span class="text-xs font-semibold text-zinc-300">Sq. Ft</span></div></div>
      <div class="text-right"><div class="text-[10px] text-red-400 uppercase">Required Boxes</div><div class="text-xl font-extrabold">${boxes} <span class="text-xs font-semibold text-zinc-300">Boxes</span></div></div>
    `;
  }
}

function applyTileCalc(idx, unit) {
  const it = builderState?.items?.[idx];
  if (!it) return;
  it.unit = unit;
  it.qty = unit === 'Box' ? Math.max(1, window._tcBoxes || 1) : Math.max(1, window._tcSqft || 1);
  closeModal();
  showToast(`Set ${it.qty} ${unit} from Tile Area Calculator`);
  render();
}

/* Inline discount validation feedback */
function checkDiscInline(idx, val) {
  const n = Math.max(0, Number(val) || 0);
  const warn = document.getElementById(`disc-warn-${idx}`);
  const inp = document.getElementById(`disc-inp-${idx}`);
  const over = n > user.maxDiscount;
  if (warn) warn.classList.toggle('hidden', !over);
  if (inp) {
    inp.classList.toggle('border-brand-red', over);
    inp.classList.toggle('bg-red-50', over);
  }
}

function checkExtraDiscInline(val) {
  const n = Math.max(0, Number(val) || 0);
  const warn = document.getElementById('extra-disc-warn');
  if (!warn) return;
  if (builderState.extraDiscountType === 'percent' && n > user.maxDiscount) {
    warn.textContent = `Exceeds your role limit! Will be capped at ${user.maxDiscount}%.`;
    warn.className = 'text-[10px] font-bold text-red-400';
  } else {
    warn.textContent = `Your maximum discount limit: ${user.maxDiscount}%`;
    warn.className = 'text-[10px] text-zinc-500';
  }
}

function prefillCust(id) {
  const c = state.customers.find(x => x.id === id);
  if (!c) return;
  builderState.customerId = c.id;
  builderState.customerName = c.name;
  builderState.customerMobile = c.mobile;
  builderState.customerAddress = c.address || '';
  builderState.customerGstin = c.gstin || '';
  render();
}

function addLine(pid) {
  const p = state.products.find(x => x.id === pid);
  if (!p) return;
  const ex = builderState.items.find(i => i.productId === pid);
  if (ex) ex.qty = Number(ex.qty) + 1;
  else builderState.items.push({
    productId: p.id, name: p.name, sku: p.sku, categoryId: p.categoryId,
    unit: p.unit, qty: 1, price: p.price, discount: 0, gst: p.gst
  });
  render();
}

function stepLineQty(idx, delta) {
  const it = builderState?.items?.[idx];
  if (!it) return;
  it.qty = Math.max(1, Math.round((Number(it.qty) + delta) * 100) / 100);
  render();
}

function removeLine(idx) {
  const removed = builderState.items.splice(idx, 1)[0];
  lastRemovedLine = { item: removed, index: idx };
  render();
  showToast(`Removed "${removed.name}"`, 'info', {
    label: 'Undo',
    onClick: () => {
      if (lastRemovedLine && builderState) {
        builderState.items.splice(lastRemovedLine.index, 0, lastRemovedLine.item);
        lastRemovedLine = null;
        render();
        showToast('Line item restored');
      }
    }
  });
}

function updLine(idx, f, val) {
  if (f === 'unit') builderState.items[idx].unit = val;
  else if (f === 'discount') {
    const n = Math.max(0, Number(val) || 0);
    if (n > user.maxDiscount) showToast(`Maximum discount for ${user.role} is ${user.maxDiscount}% — capped automatically.`, 'error');
    builderState.items[idx].discount = Math.min(user.maxDiscount, n);
  } else {
    builderState.items[idx][f] = Math.max(0, Number(val) || 0);
  }
  render();
}

function updExtraDisc(val) {
  const n = Math.max(0, Number(val) || 0);
  if (builderState.extraDiscountType === 'percent' && n > user.maxDiscount) {
    showToast(`Maximum discount for ${user.role} is ${user.maxDiscount}% — capped automatically.`, 'error');
    builderState.extraDiscountVal = user.maxDiscount;
  } else {
    builderState.extraDiscountVal = n;
  }
  render();
}

async function saveBuilderQuote() {
  if (!builderState.customerName.trim() || !builderState.customerMobile.trim()) {
    return showToast('Please enter customer name and mobile number.', 'error');
  }
  if (!builderState.items.length) {
    return showToast('Please add at least one product.', 'error');
  }
  try {
    if (builderState.id) await api('/api/quotations/' + builderState.id, { method: 'PUT', body: builderState });
    else await api('/api/quotations', { method: 'POST', body: builderState });
    showToast('Quotation saved successfully!');
    await loadAllData();
    quotesSubMode = 'list';
    builderState = null;
    render();
  } catch (e) { showToast(e.message, 'error'); }
}

function editQuote(id) {
  const found = state.quotations.find(q => q.id === id);
  if (!found) return;
  builderState = JSON.parse(JSON.stringify(found));
  currentView = 'quotations';
  quotesSubMode = 'builder';
  render();
}

function duplicateQuote(id) {
  if (!can('createQuote')) return showToast('Your role cannot create quotations.', 'error');
  const found = state.quotations.find(q => q.id === id);
  if (!found) return;
  const copy = JSON.parse(JSON.stringify(found));
  const dt = todayISO();
  copy.id = null;
  copy.number = `${state.settings.quotePrefix || 'QT'}-${new Date().getFullYear()}-${state.settings.nextQuoteSeq || 1004}`;
  copy.date = dt;
  copy.validUntil = addDaysISO(dt, state.settings.validDays || 15);
  copy.status = 'Draft';
  builderState = copy;
  currentView = 'quotations';
  quotesSubMode = 'builder';
  showToast(`Duplicated ${found.number} as new draft`);
  render();
}

async function changeQuoteStatus(id, status) {
  try {
    await api('/api/quotations/' + id, { method: 'PUT', body: { status } });
    await loadAllData();
    showToast(`Quotation marked as ${status}`);
    render();
  } catch (e) { showToast(e.message, 'error'); }
}

function deleteQuote(id) {
  const q = state.quotations.find(x => x.id === id);
  confirmDialog('Delete Quotation', `Are you sure you want to permanently delete ${q ? q.number : 'this quotation'}?`, async () => {
    try {
      await api('/api/quotations/' + id, { method: 'DELETE' });
      await loadAllData();
      showToast('Quotation deleted');
      render();
    } catch (e) { showToast(e.message, 'error'); }
  });
}

/* ==================== PREVIEW, PDF, EXCEL & WHATSAPP ==================== */
function previewQuote(id) {
  const q = state.quotations.find(x => x.id === id);
  if (q) previewQuoteObj(q);
}

function previewQuoteObj(q) {
  const t = calcQuoteTotals(q);
  const s = state.settings;
  window._previewQuote = q;
  const html = `
    <div id="print-preview-area" class="text-zinc-900 space-y-5">
      <div class="bg-brand-black text-white p-5 rounded-xl border-b-4 border-brand-red flex flex-wrap justify-between gap-4">
        <div class="flex items-center gap-3">
          ${s.logoDataUrl ? `<img src="${esc(s.logoDataUrl)}" class="w-12 h-12 rounded-lg object-cover bg-white" />` : `<img src="/logo.svg" alt="${esc(s.companyName || 'Ghartile')}" class="w-12 h-12 rounded-lg object-cover" />`}
          <div>
            <div class="text-lg font-extrabold">${esc(s.companyName || 'Ghartile')}</div>
            <div class="text-[11px] text-zinc-300">${esc(s.tagline || '')}</div>
            <div class="text-[11px] text-zinc-400">GSTIN: ${esc(s.gstin || '-')} • ${esc(s.phone || '')}</div>
          </div>
        </div>
        <div class="text-right">
          <div class="text-[11px] uppercase tracking-wider text-red-400 font-bold">GST Quotation</div>
          <div class="text-base font-extrabold">${esc(q.number)}</div>
          <div class="text-[11px] text-zinc-300">Date: ${esc(q.date)}</div>
          <div class="text-[11px] text-zinc-300">Valid Until: ${esc(q.validUntil)}</div>
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs bg-zinc-50 border border-zinc-200 rounded-xl p-4">
        <div>
          <div class="font-bold uppercase text-[10px] text-zinc-500 mb-1">Bill To</div>
          <div class="font-bold text-sm text-zinc-950">${esc(q.customerName || '-')}</div>
          <div>${esc(q.customerMobile || '')}</div>
          <div class="text-zinc-600">${esc(q.customerAddress || '')}</div>
          ${q.customerGstin ? `<div class="mt-1 font-semibold">GSTIN: ${esc(q.customerGstin)}</div>` : ''}
        </div>
        <div class="sm:text-right">
          <div class="font-bold uppercase text-[10px] text-zinc-500 mb-1">From</div>
          <div class="font-semibold">${esc(s.companyName || '')}</div>
          <div class="text-zinc-600">${esc(s.address || '')}</div>
          <div class="text-zinc-600">${esc(s.email || '')}</div>
        </div>
      </div>

      <div class="overflow-x-auto border border-zinc-200 rounded-xl">
        <table class="w-full text-left border-collapse text-xs">
          <thead>
            <tr class="bg-brand-red text-white">
              <th class="py-2 px-3">#</th>
              <th class="py-2 px-3">Product</th>
              <th class="py-2 px-2">Qty</th>
              <th class="py-2 px-2 text-right">Rate</th>
              <th class="py-2 px-2 text-center">Disc</th>
              <th class="py-2 px-2 text-center">GST</th>
              <th class="py-2 px-3 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${t.lines.map((l, i) => `
              <tr class="border-b border-zinc-100">
                <td class="py-2 px-3">${i + 1}</td>
                <td class="py-2 px-3 font-semibold">${esc(l.name)}</td>
                <td class="py-2 px-2">${l.qty} ${esc(l.unit)}</td>
                <td class="py-2 px-2 text-right">${fmtINR(l.price)}</td>
                <td class="py-2 px-2 text-center">${l.discount}%</td>
                <td class="py-2 px-2 text-center">${l.gst}%</td>
                <td class="py-2 px-3 text-right font-bold">${fmtINR(l.lineTotal)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
        <div class="space-y-2 text-zinc-600">
          ${q.notes ? `<div><div class="font-bold text-zinc-900">Notes:</div><div>${esc(q.notes)}</div></div>` : ''}
          ${s.bankDetails ? `<div><div class="font-bold text-zinc-900">Bank Details:</div><div>${esc(s.bankDetails)}</div></div>` : ''}
          ${s.terms ? `<div><div class="font-bold text-zinc-900">Terms & Conditions:</div><div class="whitespace-pre-line">${esc(s.terms)}</div></div>` : ''}
        </div>
        <div class="bg-zinc-50 border border-zinc-200 rounded-xl p-3.5 space-y-1.5 h-fit">
          <div class="flex justify-between"><span>Subtotal</span><span>${fmtINR(t.rawSubtotal)}</span></div>
          <div class="flex justify-between text-brand-red"><span>Discounts</span><span>-${fmtINR(t.itemDiscountTotal + t.extraDiscAmt)}</span></div>
          <div class="flex justify-between"><span>Taxable Value</span><span>${fmtINR(t.taxableTotal)}</span></div>
          ${t.taxMode === 'IGST'
            ? `<div class="flex justify-between"><span>IGST</span><span>${fmtINR(t.igst)}</span></div>`
            : `<div class="flex justify-between"><span>CGST</span><span>${fmtINR(t.cgst)}</span></div>
               <div class="flex justify-between"><span>SGST</span><span>${fmtINR(t.sgst)}</span></div>`}
          <div class="flex justify-between text-zinc-500"><span>Round Off</span><span>${fmtINR(t.roundOff)}</span></div>
          <div class="flex justify-between text-base font-extrabold text-brand-red border-t border-zinc-300 pt-2"><span>Grand Total</span><span>${fmtINR(t.grandTotal)}</span></div>
        </div>
      </div>
    </div>
  `;
  const footer = `
    <button onclick="closeModal()" class="px-4 py-2 rounded-lg text-sm font-semibold bg-zinc-200 text-zinc-800 no-print">Close</button>
    <button onclick="window.print()" class="px-4 py-2 rounded-lg text-sm font-semibold bg-zinc-950 text-white no-print">Print</button>
    <button onclick="downloadPDFObj(window._previewQuote)" class="px-4 py-2 rounded-lg text-sm font-semibold bg-brand-red text-white no-print">Download PDF</button>
  `;
  openModal(`Quotation Preview — ${q.number}`, html, footer, 'max-w-3xl');
}

function downloadPDF(id) {
  const q = state.quotations.find(x => x.id === id);
  if (q) downloadPDFObj(q);
}

function downloadPDFObj(q) {
  if (!window.jspdf) return showToast('PDF export is temporarily unavailable. Please try again.', 'error');
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF();
  const t = calcQuoteTotals(q);
  const s = state.settings;

  doc.setFillColor(15, 15, 18);
  doc.rect(0, 0, 210, 34, 'F');
  doc.setFillColor(220, 38, 38);
  doc.rect(0, 34, 210, 3, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(17);
  doc.setFont(undefined, 'bold');
  doc.text(s.companyName || 'Ghartile', 14, 15);
  doc.setFontSize(8.5);
  doc.setFont(undefined, 'normal');
  if (s.tagline) doc.text(s.tagline, 14, 21);
  doc.text(`GSTIN: ${s.gstin || '-'}  |  ${s.phone || ''}  |  ${s.email || ''}`, 14, 28);

  doc.setFontSize(11);
  doc.setFont(undefined, 'bold');
  doc.text(`QUOTATION # ${q.number}`, 196, 15, { align: 'right' });
  doc.setFontSize(8.5);
  doc.setFont(undefined, 'normal');
  doc.text(`Date: ${q.date}`, 196, 22, { align: 'right' });
  doc.text(`Valid Until: ${q.validUntil}`, 196, 28, { align: 'right' });

  doc.setTextColor(15, 15, 18);
  doc.setFontSize(9.5);
  doc.setFont(undefined, 'bold');
  doc.text('BILL TO:', 14, 46);
  doc.setFont(undefined, 'normal');
  doc.text(`${q.customerName || '-'}  (${q.customerMobile || '-'})`, 14, 52);
  if (q.customerAddress) doc.text(doc.splitTextToSize(q.customerAddress, 110), 14, 58);
  if (q.customerGstin) doc.text(`GSTIN: ${q.customerGstin}`, 14, 66);

  doc.autoTable({
    startY: 72,
    head: [['#', 'Product', 'Qty', 'Rate (Rs.)', 'Disc', 'GST', 'Total (Rs.)']],
    body: t.lines.map((l, i) => [
      i + 1, l.name, `${l.qty} ${l.unit}`, Number(l.price).toFixed(2), `${l.discount}%`, `${l.gst}%`, l.lineTotal.toFixed(2)
    ]),
    headStyles: { fillColor: [220, 38, 38], textColor: [255, 255, 255], fontSize: 8.5 },
    bodyStyles: { fontSize: 8 },
    columnStyles: { 3: { halign: 'right' }, 6: { halign: 'right' } }
  });

  let y = doc.lastAutoTable.finalY + 8;
  const rx = 196;
  const lx = 135;
  doc.setFontSize(9);
  doc.setTextColor(60, 60, 68);
  doc.text('Subtotal:', lx, y); doc.text(`Rs. ${t.rawSubtotal.toFixed(2)}`, rx, y, { align: 'right' }); y += 5.5;
  doc.text('Discounts:', lx, y); doc.text(`- Rs. ${(t.itemDiscountTotal + t.extraDiscAmt).toFixed(2)}`, rx, y, { align: 'right' }); y += 5.5;
  doc.text('Taxable Amount:', lx, y); doc.text(`Rs. ${t.taxableTotal.toFixed(2)}`, rx, y, { align: 'right' }); y += 5.5;
  if (t.taxMode === 'IGST') {
    doc.text('IGST:', lx, y); doc.text(`Rs. ${t.igst.toFixed(2)}`, rx, y, { align: 'right' }); y += 5.5;
  } else {
    doc.text('CGST:', lx, y); doc.text(`Rs. ${t.cgst.toFixed(2)}`, rx, y, { align: 'right' }); y += 5.5;
    doc.text('SGST:', lx, y); doc.text(`Rs. ${t.sgst.toFixed(2)}`, rx, y, { align: 'right' }); y += 5.5;
  }
  doc.text('Round Off:', lx, y); doc.text(`Rs. ${t.roundOff.toFixed(2)}`, rx, y, { align: 'right' }); y += 7;
  doc.setFontSize(11.5);
  doc.setFont(undefined, 'bold');
  doc.setTextColor(220, 38, 38);
  doc.text('Grand Total:', lx, y);
  doc.text(`Rs. ${t.grandTotal.toLocaleString('en-IN')}.00`, rx, y, { align: 'right' });

  let ly = doc.lastAutoTable.finalY + 8;
  doc.setFontSize(8);
  doc.setTextColor(40, 40, 48);
  if (q.notes) {
    doc.setFont(undefined, 'bold'); doc.text('Notes:', 14, ly); ly += 4.5;
    doc.setFont(undefined, 'normal'); doc.text(doc.splitTextToSize(q.notes, 110), 14, ly); ly += 9;
  }
  if (s.bankDetails) {
    doc.setFont(undefined, 'bold'); doc.text('Bank Details:', 14, ly); ly += 4.5;
    doc.setFont(undefined, 'normal'); doc.text(doc.splitTextToSize(s.bankDetails, 110), 14, ly); ly += 9;
  }
  if (s.terms) {
    doc.setFont(undefined, 'bold'); doc.text('Terms & Conditions:', 14, ly); ly += 4.5;
    doc.setFont(undefined, 'normal'); doc.text(doc.splitTextToSize(s.terms, 115), 14, ly);
  }
  doc.save(`${q.number}.pdf`);
}

function downloadExcel(id) {
  const q = state.quotations.find(x => x.id === id);
  if (q) downloadExcelObj(q);
}

function downloadExcelObj(q) {
  if (!window.XLSX) return showToast('Excel export is temporarily unavailable. Please try again.', 'error');
  const t = calcQuoteTotals(q);
  const rows = t.lines.map((l, i) => ({
    'S.No': i + 1, SKU: l.sku || '', Product: l.name, Qty: l.qty, Unit: l.unit,
    'Rate (₹)': Number(l.price), 'Discount %': Number(l.discount), 'GST %': Number(l.gst), 'Total (₹)': Number(l.lineTotal.toFixed(2))
  }));
  rows.push({});
  rows.push({ Product: 'Subtotal', 'Total (₹)': Number(t.rawSubtotal.toFixed(2)) });
  rows.push({ Product: 'Total Discounts', 'Total (₹)': -Number((t.itemDiscountTotal + t.extraDiscAmt).toFixed(2)) });
  rows.push({ Product: 'Taxable Amount', 'Total (₹)': Number(t.taxableTotal.toFixed(2)) });
  if (t.taxMode === 'IGST') rows.push({ Product: 'IGST', 'Total (₹)': Number(t.igst.toFixed(2)) });
  else {
    rows.push({ Product: 'CGST', 'Total (₹)': Number(t.cgst.toFixed(2)) });
    rows.push({ Product: 'SGST', 'Total (₹)': Number(t.sgst.toFixed(2)) });
  }
  rows.push({ Product: 'Grand Total', 'Total (₹)': t.grandTotal });

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Quotation');
  XLSX.writeFile(wb, `${q.number}.xlsx`);
}

function buildWAMessage(q, template) {
  const t = calcQuoteTotals(q);
  const comp = state.settings.companyName || 'Ghartile';
  const lines = t.lines.map((l, i) => `${i + 1}. ${l.name} (${l.qty} ${l.unit}) - ${fmtINR0(l.lineTotal)}`).join('\n');
  if (template === 'followup') {
    return `Hello ${q.customerName},\n\nJust following up on quotation *${q.number}* dated ${q.date} from *${comp}* for *${fmtINR(t.grandTotal)}* (valid until ${q.validUntil}).\n\nPlease let us know if you have any questions or would like to confirm your order.\n\nWarm regards,\n${comp}`;
  }
  if (template === 'approved') {
    return `Thank you ${q.customerName}! 🎉\n\nYour quotation *${q.number}* for *${fmtINR(t.grandTotal)}* with *${comp}* has been *Approved*.\n\nWe will coordinate dispatch and delivery details shortly.\n\nThank you for choosing ${comp}!`;
  }
  return `*${comp}*\nQuotation: ${q.number}\nDate: ${q.date} | Valid Till: ${q.validUntil}\nCustomer: ${q.customerName}\n\n${lines}\n\nSubtotal: ${fmtINR(t.rawSubtotal)}\nDiscount: -${fmtINR(t.itemDiscountTotal + t.extraDiscAmt)}\nGST: ${fmtINR(t.gstTotal)}\n*Grand Total: ${fmtINR(t.grandTotal)}*\n\nThank you for your business!`;
}

function shareWA(id) {
  const q = state.quotations.find(x => x.id === id);
  if (q) shareWAObj(q);
}

function shareWAObj(q) {
  activeWAShare = { quote: q, template: 'new' };
  const digits = (q.customerMobile || '').replace(/\D/g, '');
  const phone = digits.length === 10 ? '91' + digits : digits;
  const msg = buildWAMessage(q, 'new');
  openModal('Share via WhatsApp', `
    <div class="space-y-3">
      <div class="flex flex-wrap gap-1.5">
        ${[['new', 'New Quote'], ['followup', 'Gentle Follow-up'], ['approved', 'Approved Thank You']].map(([key, label]) => `
          <button type="button" onclick="setWATemplate('${key}')" data-wa-tpl="${key}" class="wa-tpl-btn px-3 py-1.5 rounded-full text-xs font-semibold border transition ${key === 'new' ? 'bg-brand-red text-white border-brand-red' : 'bg-white text-zinc-700 border-zinc-300 hover:bg-zinc-50'}">${label}</button>
        `).join('')}
      </div>
      <textarea id="wa-msg-box" rows="9" oninput="syncWALink()" class="w-full p-3 text-xs font-mono border border-zinc-300 rounded-xl bg-zinc-50 focus:outline-none focus:border-brand-red">${esc(msg)}</textarea>
      <div class="flex flex-wrap gap-2">
        <a id="wa-open-link" href="https://wa.me/${phone}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition">
          <i data-lucide="message-circle" class="w-4 h-4"></i> Open WhatsApp
        </a>
        <button type="button" onclick="copyWAMsg()" class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-950 hover:bg-zinc-800 text-white text-xs font-bold transition">
          <i data-lucide="copy" class="w-4 h-4"></i> Copy Text
        </button>
      </div>
    </div>
  `);
}

function setWATemplate(key) {
  if (!activeWAShare.quote) return;
  activeWAShare.template = key;
  document.querySelectorAll('.wa-tpl-btn').forEach(btn => {
    const active = btn.getAttribute('data-wa-tpl') === key;
    btn.className = `wa-tpl-btn px-3 py-1.5 rounded-full text-xs font-semibold border transition ${active ? 'bg-brand-red text-white border-brand-red' : 'bg-white text-zinc-700 border-zinc-300 hover:bg-zinc-50'}`;
  });
  const box = document.getElementById('wa-msg-box');
  if (box) box.value = buildWAMessage(activeWAShare.quote, key);
  syncWALink();
}

function syncWALink() {
  const link = document.getElementById('wa-open-link');
  const box = document.getElementById('wa-msg-box');
  if (!link || !box || !activeWAShare.quote) return;
  const digits = (activeWAShare.quote.customerMobile || '').replace(/\D/g, '');
  const phone = digits.length === 10 ? '91' + digits : digits;
  link.href = `https://wa.me/${phone}?text=${encodeURIComponent(box.value)}`;
}

function copyWAMsg() {
  const txt = document.getElementById('wa-msg-box')?.value || '';
  if (navigator.clipboard) {
    navigator.clipboard.writeText(txt).then(() => showToast('Message copied to clipboard!')).catch(() => showToast('Could not copy message', 'error'));
  }
}

/* ==================== PRODUCTS ==================== */
function renderProducts() {
  const s = filters.productSearch.toLowerCase();
  const list = state.products.filter(p =>
    (filters.productCat === 'all' || p.categoryId === filters.productCat) &&
    (!s || p.name.toLowerCase().includes(s) || p.sku.toLowerCase().includes(s))
  );
  return `
    <div class="flex flex-wrap justify-between items-center gap-3 mb-4">
      <input id="product-search" value="${esc(filters.productSearch)}" oninput="filters.productSearch=this.value; render();" placeholder="Search product name or SKU…" class="px-3.5 py-2 text-sm bg-white border border-zinc-200 rounded-xl w-72 max-w-full focus:outline-none focus:border-brand-red" />
      ${can('editProducts') ? `<button onclick="openProductModal()" class="bg-brand-red hover:bg-brand-redDark text-white text-sm font-semibold px-4 py-2 rounded-xl transition shadow-sm">+ Add Product</button>` : ''}
    </div>
    <div class="flex gap-2 overflow-x-auto pb-2 mb-4 scrollbar-thin">
      ${[{ id: 'all', name: 'All' }, ...state.categories].map(c => `<button onclick="filters.productCat='${c.id}'; render();" class="px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition ${filters.productCat === c.id ? 'bg-brand-red text-white' : 'bg-white border border-zinc-200 text-zinc-700 hover:bg-zinc-50'}">${esc(c.name)}</button>`).join('')}
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
      ${list.map(p => `
        <div class="bg-white rounded-2xl border border-zinc-200 overflow-hidden shadow-sm hover:shadow-md transition flex flex-col">
          <div class="relative group overflow-hidden">
            <img src="${esc(p.image)}" alt="${esc(p.name)}" onclick="openLightbox('${esc(p.image)}','${esc(p.name)}','${esc(p.sku)} • ${fmtINR0(p.price)} / ${esc(p.unit)}')" class="w-full h-40 object-cover bg-zinc-100 cursor-zoom-in group-hover:scale-105 transition duration-200" />
            <span class="absolute top-2.5 right-2.5 text-[10px] font-bold px-2 py-0.5 rounded-full bg-brand-black/85 text-white">GST ${p.gst}%</span>
            <button type="button" onclick="openLightbox('${esc(p.image)}','${esc(p.name)}','${esc(p.sku)} • ${fmtINR0(p.price)} / ${esc(p.unit)}')" class="absolute bottom-2 right-2 p-1.5 rounded-lg bg-black/60 text-white opacity-0 group-hover:opacity-100 transition" title="Zoom photo">
              <i data-lucide="zoom-in" class="w-3.5 h-3.5"></i>
            </button>
          </div>
          <div class="p-4 flex-1 flex flex-col">
            <div class="flex items-center justify-between gap-2">
              <div class="text-[11px] text-zinc-500 font-medium truncate">${esc(getCategoryName(p.categoryId))} • ${esc(p.sku)}</div>
              ${stockPill(p.stock)}
            </div>
            <div class="font-bold text-sm mt-1 text-zinc-900 line-clamp-2">${esc(p.name)}</div>
            <div class="flex justify-between items-baseline mt-auto pt-3">
              <span class="text-lg font-extrabold text-brand-red">${fmtINR0(p.price)}</span>
              <span class="text-xs text-zinc-500">per ${esc(p.unit)}</span>
            </div>
            <div class="text-[11px] text-zinc-400 mt-0.5">Qty: ${p.stock} ${esc(p.unit)}${p.hsn ? ` • HSN ${esc(p.hsn)}` : ''}</div>
            <button type="button" onclick="quickAddProductToDraft('${p.id}')" class="mt-3 w-full py-1.5 rounded-lg bg-brand-black hover:bg-brand-red text-white text-xs font-semibold transition flex items-center justify-center gap-1.5">
              <i data-lucide="plus" class="w-3.5 h-3.5"></i> Add to Draft Quote
            </button>
            ${can('editProducts') ? `
              <div class="flex gap-2 mt-2 pt-2 border-t border-zinc-100">
                <button onclick="openProductModal('${p.id}')" class="flex-1 py-1.5 rounded-lg bg-zinc-100 hover:bg-zinc-200 text-xs font-semibold transition">Edit</button>
                <button onclick="delProduct('${p.id}')" class="py-1.5 px-3 rounded-lg bg-red-50 hover:bg-red-100 text-brand-red text-xs font-semibold transition">Delete</button>
              </div>` : ''}
          </div>
        </div>
      `).join('') || '<div class="col-span-full py-12 text-center text-sm text-zinc-500 bg-white rounded-2xl border border-zinc-200">No products found.</div>'}
    </div>
  `;
}

function openProductModal(id = null) {
  const p = id
    ? state.products.find(x => x.id === id)
    : { name: '', sku: '', categoryId: state.categories[0]?.id, unit: 'Box', price: 0, gst: state.settings.defaultGst || 18, hsn: '', stock: 50, image: '/uploads/tiles.jpg', notes: '' };
  window._prodImg = p.image;
  openModal(id ? 'Edit Product' : 'Add Product', `
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
      <div class="sm:col-span-2">
        <div id="prod-dropzone"
             ondragover="event.preventDefault(); this.classList.add('dropzone-active');"
             ondragleave="this.classList.remove('dropzone-active');"
             ondrop="onProdImgDrop(event)"
             onclick="document.getElementById('pf-file').click()"
             class="cursor-pointer flex items-center gap-4 p-3.5 bg-zinc-50 hover:bg-zinc-100 rounded-xl border-2 border-dashed border-zinc-300 transition">
          <img id="pf-preview" src="${esc(p.image)}" alt="Preview" class="w-16 h-16 rounded-lg object-cover bg-zinc-200 shrink-0" />
          <div class="flex-1 min-w-0">
            <div class="text-xs font-bold text-zinc-800">Drag & drop image here, or click to browse</div>
            <div class="text-[11px] text-zinc-500 mt-0.5">Supports JPG, PNG, WebP (max 5 MB)</div>
          </div>
          <input id="pf-file" type="file" accept="image/jpeg,image/png,image/webp" onchange="uploadProdImgFile(this.files?.[0])" class="hidden" />
        </div>
      </div>
      <div class="sm:col-span-2">
        <label class="block text-[11px] font-semibold text-zinc-500 mb-1">Product Name *</label>
        <input id="pf-name" placeholder="e.g. Carrara Glossy Tile" value="${esc(p.name)}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" />
      </div>
      <div>
        <label class="block text-[11px] font-semibold text-zinc-500 mb-1">SKU *</label>
        <input id="pf-sku" placeholder="e.g. TL-CAR-6060" value="${esc(p.sku)}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" />
      </div>
      <div>
        <label class="block text-[11px] font-semibold text-zinc-500 mb-1">Category</label>
        <select id="pf-cat" class="w-full px-3 py-2 border border-zinc-300 rounded-xl bg-white">${state.categories.map(c => `<option value="${c.id}" ${p.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      </div>
      <div>
        <label class="block text-[11px] font-semibold text-zinc-500 mb-1">Price (₹)</label>
        <input id="pf-price" type="number" min="0" step="any" value="${p.price}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" />
      </div>
      <div>
        <label class="block text-[11px] font-semibold text-zinc-500 mb-1">Unit</label>
        <select id="pf-unit" class="w-full px-3 py-2 border border-zinc-300 rounded-xl bg-white">${UNIT_OPTIONS.map(u => `<option ${p.unit === u ? 'selected' : ''}>${u}</option>`).join('')}</select>
      </div>
      <div>
        <label class="block text-[11px] font-semibold text-zinc-500 mb-1">GST %</label>
        <input id="pf-gst" type="number" min="0" max="28" step="any" value="${p.gst}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" />
      </div>
      <div>
        <label class="block text-[11px] font-semibold text-zinc-500 mb-1">Stock Qty</label>
        <input id="pf-stock" type="number" min="0" value="${p.stock}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" />
      </div>
      <div class="sm:col-span-2">
        <label class="block text-[11px] font-semibold text-zinc-500 mb-1">HSN Code (optional)</label>
        <input id="pf-hsn" placeholder="e.g. 6907" value="${esc(p.hsn || '')}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" />
      </div>
      <div class="sm:col-span-2">
        <label class="block text-[11px] font-semibold text-zinc-500 mb-1">Short Description / Notes</label>
        <input id="pf-notes" placeholder="Finish, coverage, dimensions…" value="${esc(p.notes || '')}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" />
      </div>
    </div>
  `, `
    <button onclick="closeModal()" class="px-4 py-2 rounded-lg bg-zinc-200 text-sm font-semibold">Cancel</button>
    <button onclick="saveProd('${id || ''}')" class="px-4 py-2 rounded-lg bg-brand-red hover:bg-brand-redDark text-white text-sm font-semibold">Save Product</button>
  `);
}

function onProdImgDrop(e) {
  e.preventDefault();
  e.currentTarget.classList.remove('dropzone-active');
  const file = e.dataTransfer?.files?.[0];
  if (file) uploadProdImgFile(file);
}

async function uploadProdImgFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const prev = document.getElementById('pf-preview');
    if (prev) prev.src = reader.result;
  };
  reader.readAsDataURL(file);

  const fd = new FormData();
  fd.append('image', file);
  try {
    const r = await api('/api/products/upload', { method: 'POST', body: fd });
    window._prodImg = r.url;
    const prev = document.getElementById('pf-preview');
    if (prev) prev.src = r.url;
    showToast('Image uploaded!');
  } catch (e) { showToast(e.message, 'error'); }
}

async function saveProd(id) {
  const name = document.getElementById('pf-name').value.trim();
  const sku = document.getElementById('pf-sku').value.trim();
  if (!name || !sku) return showToast('Product name and SKU are required.', 'error');
  const body = {
    name, sku,
    categoryId: document.getElementById('pf-cat').value,
    price: Number(document.getElementById('pf-price').value) || 0,
    unit: document.getElementById('pf-unit').value,
    gst: Number(document.getElementById('pf-gst').value) || 0,
    stock: Number(document.getElementById('pf-stock').value) || 0,
    hsn: document.getElementById('pf-hsn').value.trim(),
    notes: document.getElementById('pf-notes').value.trim(),
    image: window._prodImg
  };
  try {
    if (id) await api('/api/products/' + id, { method: 'PUT', body });
    else await api('/api/products', { method: 'POST', body });
    await loadAllData();
    closeModal();
    showToast('Product saved!');
    render();
  } catch (e) { showToast(e.message, 'error'); }
}

function delProduct(id) {
  const p = state.products.find(x => x.id === id);
  confirmDialog('Delete Product', `Remove "${p ? p.name : 'this product'}" from the catalogue?`, async () => {
    try {
      await api('/api/products/' + id, { method: 'DELETE' });
      await loadAllData();
      showToast('Product deleted');
      render();
    } catch (e) { showToast(e.message, 'error'); }
  });
}

/* ==================== CATEGORIES ==================== */
function renderCategories() {
  return `
    ${can('editProducts') ? `<div class="flex justify-end mb-4"><button onclick="openCategoryModal()" class="bg-brand-red hover:bg-brand-redDark text-white text-sm font-semibold px-4 py-2 rounded-xl transition shadow-sm">+ Add Category</button></div>` : ''}
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      ${state.categories.map(c => {
        const cnt = state.products.filter(p => p.categoryId === c.id).length;
        return `
          <div onclick="navigate('products', { productCat: '${c.id}' })" class="cursor-pointer bg-white rounded-2xl border border-zinc-200 hover:border-brand-red overflow-hidden shadow-sm hover:shadow-md transition group">
            <img src="${esc(c.image)}" alt="${esc(c.name)}" class="w-full h-40 object-cover group-hover:scale-[1.02] transition" />
            <div class="p-4 flex justify-between items-center gap-3">
              <div class="min-w-0">
                <h3 class="font-bold text-zinc-950 truncate">${esc(c.name)}</h3>
                <p class="text-xs text-zinc-500 truncate">${esc(c.description)}</p>
              </div>
              <span class="px-2.5 py-1 rounded-full bg-brand-red text-white text-xs font-bold shrink-0">${cnt} ${cnt === 1 ? 'item' : 'items'}</span>
            </div>
          </div>`;
      }).join('')}
    </div>
  `;
}

function openCategoryModal() {
  openModal('Add Category', `
    <div class="space-y-3 text-sm">
      <div><label class="block text-[11px] font-semibold text-zinc-500 mb-1">Category Name *</label><input id="cat-name" placeholder="e.g. Sanitaryware" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" /></div>
      <div><label class="block text-[11px] font-semibold text-zinc-500 mb-1">Description</label><input id="cat-desc" placeholder="Short description" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" /></div>
    </div>
  `, `
    <button onclick="closeModal()" class="px-4 py-2 rounded-lg bg-zinc-200 text-sm font-semibold">Cancel</button>
    <button onclick="saveCategory()" class="px-4 py-2 rounded-lg bg-brand-red text-white text-sm font-semibold">Save Category</button>
  `);
}

async function saveCategory() {
  const name = document.getElementById('cat-name').value.trim();
  const description = document.getElementById('cat-desc').value.trim();
  if (!name) return showToast('Category name is required.', 'error');
  try {
    await api('/api/categories', { method: 'POST', body: { name, description } });
    await loadAllData();
    closeModal();
    showToast('Category added!');
    render();
  } catch (e) { showToast(e.message, 'error'); }
}

/* ==================== CUSTOMERS ==================== */
function renderCustomers() {
  const s = filters.customerSearch.toLowerCase();
  const list = state.customers.filter(c =>
    !s || c.name.toLowerCase().includes(s) || c.mobile.includes(s) || (c.address || '').toLowerCase().includes(s)
  );
  return `
    <div class="flex flex-wrap justify-between items-center gap-3 mb-4">
      <input id="customer-search" value="${esc(filters.customerSearch)}" oninput="filters.customerSearch=this.value; render();" placeholder="Search customer name, mobile…" class="px-3.5 py-2 text-sm bg-white border border-zinc-200 rounded-xl w-72 max-w-full focus:outline-none focus:border-brand-red" />
      <button onclick="openCustModal()" class="bg-brand-red hover:bg-brand-redDark text-white text-sm font-semibold px-4 py-2 rounded-xl transition shadow-sm">+ Add Customer</button>
    </div>
    <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm overflow-x-auto">
      <table class="w-full text-left border-collapse">
        <thead>
          <tr class="bg-zinc-950 text-white text-[11px] uppercase">
            <th class="py-3 px-4">Customer</th>
            <th class="py-3 px-4">Mobile</th>
            <th class="py-3 px-4 hidden md:table-cell">Address</th>
            <th class="py-3 px-4 text-center">Quotes</th>
            <th class="py-3 px-4 text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${list.map(c => {
            const cQuotes = state.quotations.filter(q => q.customerId === c.id);
            return `<tr class="border-b border-zinc-100 hover:bg-zinc-50">
              <td class="py-3 px-4 font-bold text-sm">${esc(c.name)}${c.gstin ? `<div class="text-[11px] font-normal text-zinc-500">GSTIN: ${esc(c.gstin)}</div>` : ''}</td>
              <td class="py-3 px-4 text-sm whitespace-nowrap">${esc(c.mobile)}${c.email ? `<div class="text-[11px] text-zinc-500">${esc(c.email)}</div>` : ''}</td>
              <td class="py-3 px-4 text-xs text-zinc-600 hidden md:table-cell max-w-xs truncate">${esc(c.address || '-')}</td>
              <td class="py-3 px-4 text-center text-xs font-bold">${cQuotes.length}</td>
              <td class="py-3 px-4 text-right whitespace-nowrap space-x-1">
                <button onclick="openNewQuote('${c.id}')" class="px-2.5 py-1 rounded-lg bg-brand-red hover:bg-brand-redDark text-white text-xs font-semibold transition">+ Quote</button>
                <button onclick="openCustModal('${c.id}')" class="p-1.5 rounded-lg hover:bg-zinc-200 text-zinc-700" title="Edit"><i data-lucide="pencil" class="w-4 h-4"></i></button>
                ${can('deleteQuotes') ? `<button onclick="delCust('${c.id}')" class="p-1.5 rounded-lg hover:bg-red-50 text-red-600" title="Delete"><i data-lucide="trash-2" class="w-4 h-4"></i></button>` : ''}
              </td>
            </tr>`;
          }).join('') || '<tr><td colspan="5" class="py-10 text-center text-sm text-zinc-500">No customers found.</td></tr>'}
        </tbody>
      </table>
    </div>
  `;
}

function openCustModal(id = null) {
  const c = id ? state.customers.find(x => x.id === id) : { name: '', mobile: '', email: '', address: '', gstin: '' };
  openModal(id ? 'Edit Customer' : 'Add Customer', `
    <div class="space-y-3 text-sm">
      <div><label class="block text-[11px] font-semibold text-zinc-500 mb-1">Full Name *</label><input id="cm-name" placeholder="Customer name" value="${esc(c.name)}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" /></div>
      <div><label class="block text-[11px] font-semibold text-zinc-500 mb-1">Mobile Number *</label><input id="cm-mobile" placeholder="10-digit mobile" value="${esc(c.mobile)}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" /></div>
      <div><label class="block text-[11px] font-semibold text-zinc-500 mb-1">Email (optional)</label><input id="cm-email" type="email" placeholder="customer@example.com" value="${esc(c.email || '')}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" /></div>
      <div><label class="block text-[11px] font-semibold text-zinc-500 mb-1">Address</label><input id="cm-addr" placeholder="Site or billing address" value="${esc(c.address || '')}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" /></div>
      <div><label class="block text-[11px] font-semibold text-zinc-500 mb-1">GSTIN (optional)</label><input id="cm-gstin" placeholder="e.g. 22AABCB1234F1Z2" value="${esc(c.gstin || '')}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" /></div>
    </div>
  `, `
    <button onclick="closeModal()" class="px-4 py-2 rounded-lg bg-zinc-200 text-sm font-semibold">Cancel</button>
    <button onclick="saveCust('${id || ''}')" class="px-4 py-2 rounded-lg bg-brand-red text-white text-sm font-semibold">Save Customer</button>
  `);
}

async function saveCust(id = '') {
  const body = {
    name: document.getElementById('cm-name').value.trim(),
    mobile: document.getElementById('cm-mobile').value.trim(),
    email: document.getElementById('cm-email').value.trim(),
    address: document.getElementById('cm-addr').value.trim(),
    gstin: document.getElementById('cm-gstin').value.trim()
  };
  if (!body.name || !body.mobile) return showToast('Name and mobile number are required.', 'error');
  try {
    if (id) await api('/api/customers/' + id, { method: 'PUT', body });
    else await api('/api/customers', { method: 'POST', body });
    await loadAllData();
    closeModal();
    showToast('Customer saved!');
    render();
  } catch (e) { showToast(e.message, 'error'); }
}

function delCust(id) {
  const c = state.customers.find(x => x.id === id);
  confirmDialog('Delete Customer', `Delete "${c ? c.name : 'this customer'}" from the directory?`, async () => {
    try {
      await api('/api/customers/' + id, { method: 'DELETE' });
      await loadAllData();
      showToast('Customer deleted');
      render();
    } catch (e) { showToast(e.message, 'error'); }
  });
}

/* ==================== REPORTS ==================== */
function renderReports() {
  const qs = state.quotations.filter(q => filters.reportStatus === 'all' || q.status === filters.reportStatus);
  const total = qs.reduce((s, q) => s + calcQuoteTotals(q).grandTotal, 0);
  const totalGst = qs.reduce((s, q) => s + calcQuoteTotals(q).gstTotal, 0);

  const byProduct = {};
  qs.forEach(q => {
    calcQuoteTotals(q).lines.forEach(ln => {
      if (!byProduct[ln.name]) byProduct[ln.name] = { name: ln.name, cat: getCategoryName(ln.categoryId), qty: 0, value: 0 };
      byProduct[ln.name].qty += Number(ln.qty) || 0;
      byProduct[ln.name].value += ln.taxable;
    });
  });
  const topProducts = Object.values(byProduct).sort((a, b) => b.value - a.value).slice(0, 8);

  return `
    <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
      <div class="text-xs font-semibold text-zinc-500">Filter report by quotation status:</div>
      <div class="flex gap-1.5 flex-wrap items-center">
        ${['all', 'Approved', 'Sent', 'Draft', 'Rejected'].map(st => `
          <button onclick="filters.reportStatus='${st}'; render();" class="px-3 py-1.5 rounded-full text-xs font-semibold border transition ${filters.reportStatus === st ? 'bg-brand-red text-white border-brand-red' : 'bg-white text-zinc-700 border-zinc-200 hover:bg-zinc-50'}">
            ${st === 'all' ? 'All' : st}
          </button>
        `).join('')}
        <button onclick="exportReportsExcel()" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-brand-black hover:bg-brand-red text-white text-xs font-semibold transition">
          <i data-lucide="sheet" class="w-3.5 h-3.5"></i> Export Excel
        </button>
      </div>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-5">
      <button type="button" onclick="navigate('quotations', { mode: 'list', quoteStatus: filters.reportStatus })" class="text-left bg-white hover:border-brand-red p-5 rounded-2xl border border-zinc-200 shadow-sm transition">
        <div class="text-xs text-zinc-500 uppercase font-semibold">Total Value</div>
        <div class="text-2xl font-extrabold mt-1" data-countup="${total}" data-prefix="₹" data-fmt="inr">${fmtINR0(total)}</div>
      </button>
      <button type="button" onclick="navigate('quotations', { mode: 'list', quoteStatus: filters.reportStatus })" class="text-left bg-white hover:border-brand-red p-5 rounded-2xl border border-zinc-200 shadow-sm transition">
        <div class="text-xs text-zinc-500 uppercase font-semibold">Quotations</div>
        <div class="text-2xl font-extrabold mt-1" data-countup="${qs.length}">${qs.length}</div>
      </button>
      <div class="bg-white p-5 rounded-2xl border border-zinc-200 shadow-sm">
        <div class="text-xs text-zinc-500 uppercase font-semibold">Avg Quote Value</div>
        <div class="text-2xl font-extrabold mt-1" data-countup="${qs.length ? total / qs.length : 0}" data-prefix="₹" data-fmt="inr">${fmtINR0(qs.length ? total / qs.length : 0)}</div>
      </div>
      <div class="bg-white p-5 rounded-2xl border border-zinc-200 shadow-sm">
        <div class="text-xs text-zinc-500 uppercase font-semibold">Total GST</div>
        <div class="text-2xl font-extrabold mt-1 text-brand-red" data-countup="${totalGst}" data-prefix="₹" data-fmt="inr">${fmtINR0(totalGst)}</div>
      </div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
      <div class="bg-white p-5 rounded-2xl border border-zinc-200 shadow-sm min-w-0">
        <h3 class="font-bold text-sm mb-3">Sales by Staff Member</h3>
        <div class="relative h-64"><canvas id="rep-chart"></canvas></div>
      </div>
      <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm overflow-hidden min-w-0">
        <div class="px-5 py-4 border-b border-zinc-100"><h3 class="font-bold text-sm">Top Quoted Products</h3></div>
        <div class="overflow-x-auto">
          <table class="w-full text-left border-collapse text-xs">
            <thead><tr class="bg-zinc-950 text-white uppercase"><th class="py-2.5 px-4">Product</th><th class="py-2.5 px-3">Qty</th><th class="py-2.5 px-4 text-right">Taxable Value</th></tr></thead>
            <tbody>
              ${topProducts.map(p => `<tr onclick="filters.productSearch='${esc(p.name)}'; filters.productCat='all'; navigate('products');" class="cursor-pointer border-b border-zinc-100 hover:bg-zinc-50"><td class="py-2.5 px-4 font-semibold">${esc(p.name)}<div class="text-[10px] text-zinc-400 font-normal">${esc(p.cat)}</div></td><td class="py-2.5 px-3">${p.qty}</td><td class="py-2.5 px-4 text-right font-bold">${fmtINR0(p.value)}</td></tr>`).join('') || '<tr><td colspan="3" class="py-8 text-center text-zinc-500">No data for this filter.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function initRepCharts() {
  const c = document.getElementById('rep-chart');
  if (!c || !window.Chart) return;
  const qs = state.quotations.filter(q => filters.reportStatus === 'all' || q.status === filters.reportStatus);
  activeCharts.push(new Chart(c, {
    type: 'bar',
    data: {
      labels: state.staff.map(s => s.name),
      datasets: [{
        label: 'Quoted (₹)',
        data: state.staff.map(s => qs.filter(q => q.createdBy === s.id).reduce((a, q) => a + calcQuoteTotals(q).grandTotal, 0)),
        backgroundColor: '#DC2626',
        borderRadius: 8
      }]
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
  }));
}

function exportReportsExcel() {
  if (!window.XLSX) return showToast('Excel export is temporarily unavailable. Please try again.', 'error');
  const qs = state.quotations.filter(q => filters.reportStatus === 'all' || q.status === filters.reportStatus);
  const rows = qs.map(q => {
    const t = calcQuoteTotals(q);
    return {
      'Quote #': q.number,
      Date: q.date,
      Customer: q.customerName,
      Mobile: q.customerMobile,
      Status: q.status,
      'Created By': getStaffName(q.createdBy),
      'Taxable (₹)': t.taxableTotal,
      'GST (₹)': t.gstTotal,
      'Grand Total (₹)': t.grandTotal
    };
  });
  const totalGrand = rows.reduce((s, r) => s + r['Grand Total (₹)'], 0);
  const totalGst = rows.reduce((s, r) => s + r['GST (₹)'], 0);
  rows.push({});
  rows.push({ Customer: 'TOTAL', 'GST (₹)': Number(totalGst.toFixed(2)), 'Grand Total (₹)': totalGrand });
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sales Report');
  XLSX.writeFile(wb, `Ghartile-Report-${todayISO()}.xlsx`);
}

/* ==================== STAFF & ACCESS ==================== */
function renderStaff() {
  const keys = [
    ['createQuote', 'Create Quote'],
    ['editProducts', 'Edit Products'],
    ['editPrice', 'Override Price'],
    ['deleteQuotes', 'Delete Quotes'],
    ['viewReports', 'View Reports'],
    ['manageStaff', 'Manage Staff'],
    ['editSettings', 'Edit Settings']
  ];
  return `
    ${can('manageStaff') ? `<div class="flex justify-end mb-4"><button onclick="openStaffModal()" class="bg-brand-red hover:bg-brand-redDark text-white text-sm font-semibold px-4 py-2 rounded-xl transition shadow-sm">+ Add Staff Account</button></div>` : ''}
    <div class="space-y-4">
      ${state.staff.map(s => `
        <div class="bg-white p-5 rounded-2xl border border-zinc-200 shadow-sm ${s.active ? '' : 'opacity-60'}">
          <div class="flex flex-wrap justify-between items-center gap-3 mb-4 pb-3 border-b border-zinc-100">
            <div>
              <div class="flex items-center gap-2">
                <span class="font-bold text-sm text-zinc-950">${esc(s.name)}</span>
                <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${s.active ? 'bg-emerald-50 text-emerald-700' : 'bg-zinc-200 text-zinc-600'}">${s.active ? 'Active' : 'Inactive'}</span>
              </div>
              <div class="text-xs text-zinc-500 mt-0.5">${esc(s.email)} • <strong class="text-zinc-800">${esc(s.role)}</strong> • Max Discount: <strong class="text-brand-red">${s.maxDiscount}%</strong></div>
            </div>
            ${can('manageStaff') ? `<button onclick="openStaffModal('${s.id}')" class="px-3 py-1.5 rounded-lg bg-zinc-100 hover:bg-zinc-200 text-xs font-semibold transition">Edit Account</button>` : ''}
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            ${keys.map(([k, l]) => `
              <label class="text-xs flex items-center gap-2 cursor-pointer">
                <input type="checkbox" ${s.perms?.[k] ? 'checked' : ''} ${can('manageStaff') ? '' : 'disabled'} onchange="updStaffPerm('${s.id}','${k}',this.checked)" class="accent-red-600 w-3.5 h-3.5" />
                <span>${l}</span>
              </label>
            `).join('')}
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

function openStaffModal(id = null) {
  const s = id ? state.staff.find(x => x.id === id) : { name: '', email: '', role: 'Sales Staff', maxDiscount: 10, active: true };
  openModal(id ? 'Edit Staff Account' : 'Add Staff Account', `
    <div class="space-y-3 text-sm">
      <div><label class="block text-[11px] font-semibold text-zinc-500 mb-1">Full Name *</label><input id="sm-name" value="${esc(s.name)}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" /></div>
      <div><label class="block text-[11px] font-semibold text-zinc-500 mb-1">Email *</label><input id="sm-email" type="email" value="${esc(s.email)}" ${id ? 'disabled' : ''} class="w-full px-3 py-2 border border-zinc-300 rounded-xl disabled:bg-zinc-100" /></div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] font-semibold text-zinc-500 mb-1">Role</label>
          <select id="sm-role" class="w-full px-3 py-2 border border-zinc-300 rounded-xl bg-white">
            ${['Admin', 'Sales Manager', 'Sales Staff'].map(r => `<option ${s.role === r ? 'selected' : ''}>${r}</option>`).join('')}
          </select>
        </div>
        <div>
          <label class="block text-[11px] font-semibold text-zinc-500 mb-1">Max Discount %</label>
          <input id="sm-disc" type="number" min="0" max="100" value="${s.maxDiscount}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" />
        </div>
      </div>
      <div><label class="block text-[11px] font-semibold text-zinc-500 mb-1">${id ? 'New Password (leave blank to keep current)' : 'Password *'}</label><input id="sm-pwd" type="password" placeholder="${id ? '••••••••' : 'Create a strong password'}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl" /></div>
      ${id ? `<label class="flex items-center gap-2 text-xs font-semibold"><input id="sm-active" type="checkbox" ${s.active ? 'checked' : ''} class="accent-red-600" /> Account is active</label>` : ''}
    </div>
  `, `
    <button onclick="closeModal()" class="px-4 py-2 rounded-lg bg-zinc-200 text-sm font-semibold">Cancel</button>
    <button onclick="saveStaff('${id || ''}')" class="px-4 py-2 rounded-lg bg-brand-red text-white text-sm font-semibold">Save Account</button>
  `);
}

async function saveStaff(id = '') {
  const name = document.getElementById('sm-name').value.trim();
  const email = document.getElementById('sm-email').value.trim();
  const role = document.getElementById('sm-role').value;
  const maxDiscount = Number(document.getElementById('sm-disc').value) || 0;
  const password = document.getElementById('sm-pwd').value;
  if (!name || (!id && (!email || !password))) return showToast('Please fill in all required fields.', 'error');
  try {
    if (id) {
      const body = { name, role, maxDiscount, active: document.getElementById('sm-active').checked };
      if (password) body.password = password;
      await api('/api/staff/' + id, { method: 'PUT', body });
    } else {
      await api('/api/staff', { method: 'POST', body: { name, email, role, maxDiscount, password } });
    }
    await loadAllData();
    closeModal();
    showToast('Staff account saved!');
    render();
  } catch (e) { showToast(e.message, 'error'); }
}

async function updStaffPerm(id, k, v) {
  const st = state.staff.find(x => x.id === id);
  if (!st) return;
  const perms = { ...st.perms, [k]: v };
  try {
    await api('/api/staff/' + id, { method: 'PUT', body: { perms } });
    await loadAllData();
    showToast('Permission updated');
    render();
  } catch (e) { showToast(e.message, 'error'); }
}

/* ==================== SETTINGS ==================== */
function renderSettings() {
  const s = state.settings;
  const ed = can('editSettings');
  window._logoDataUrl = s.logoDataUrl || '';
  return `
    <div class="max-w-3xl bg-white p-5 sm:p-6 rounded-2xl border border-zinc-200 shadow-sm space-y-5 text-sm">
      <div class="flex flex-wrap items-center gap-4 pb-4 border-b border-zinc-100">
        <div id="set-logo-preview" class="w-16 h-16 rounded-xl flex items-center justify-center overflow-hidden shrink-0 border border-zinc-300">
          ${s.logoDataUrl ? `<img src="${esc(s.logoDataUrl)}" class="w-full h-full object-cover" />` : `<img src="/logo.svg" alt="${esc(s.companyName || 'Ghartile')}" class="w-full h-full object-cover" />`}
        </div>
        <div class="flex-1 min-w-0">
          <div class="font-bold text-sm text-zinc-900">Company Logo</div>
          <div class="text-xs text-zinc-500 mb-2">Displayed in the sidebar and printed quotations</div>
          ${ed ? `
            <div class="flex flex-wrap items-center gap-2">
              <input type="file" accept="image/jpeg,image/png,image/webp" onchange="onLogoPick(this)" class="text-xs max-w-full" />
              ${s.logoDataUrl ? `<button type="button" onclick="clearLogo()" class="text-xs text-brand-red font-semibold hover:underline">Remove</button>` : ''}
            </div>` : ''}
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label class="block text-xs font-semibold text-zinc-600 mb-1">Company Name</label>
          <input id="set-name" ${ed ? '' : 'disabled'} value="${esc(s.companyName || '')}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl disabled:bg-zinc-100" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-zinc-600 mb-1">Tagline</label>
          <input id="set-tagline" ${ed ? '' : 'disabled'} value="${esc(s.tagline || '')}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl disabled:bg-zinc-100" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-zinc-600 mb-1">GSTIN</label>
          <input id="set-gstin" ${ed ? '' : 'disabled'} value="${esc(s.gstin || '')}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl disabled:bg-zinc-100" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-zinc-600 mb-1">Phone</label>
          <input id="set-phone" ${ed ? '' : 'disabled'} value="${esc(s.phone || '')}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl disabled:bg-zinc-100" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-zinc-600 mb-1">Email</label>
          <input id="set-email" type="email" ${ed ? '' : 'disabled'} value="${esc(s.email || '')}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl disabled:bg-zinc-100" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-zinc-600 mb-1">Tax Mode</label>
          <select id="set-taxmode" ${ed ? '' : 'disabled'} class="w-full px-3 py-2 border border-zinc-300 rounded-xl bg-white disabled:bg-zinc-100">
            <option value="CGST_SGST" ${s.taxMode === 'CGST_SGST' ? 'selected' : ''}>CGST + SGST (Intra-state)</option>
            <option value="IGST" ${s.taxMode === 'IGST' ? 'selected' : ''}>IGST (Inter-state)</option>
          </select>
        </div>
        <div class="sm:col-span-2">
          <label class="block text-xs font-semibold text-zinc-600 mb-1">Business Address</label>
          <input id="set-addr" ${ed ? '' : 'disabled'} value="${esc(s.address || '')}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl disabled:bg-zinc-100" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-zinc-600 mb-1">Default GST %</label>
          <input id="set-gst" type="number" min="0" max="28" ${ed ? '' : 'disabled'} value="${s.defaultGst || 18}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl disabled:bg-zinc-100" />
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs font-semibold text-zinc-600 mb-1">Quote Prefix</label>
            <input id="set-prefix" ${ed ? '' : 'disabled'} value="${esc(s.quotePrefix || 'QT')}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl disabled:bg-zinc-100" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-zinc-600 mb-1">Valid Days</label>
            <input id="set-valid" type="number" min="1" ${ed ? '' : 'disabled'} value="${s.validDays || 15}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl disabled:bg-zinc-100" />
          </div>
        </div>
        <div class="sm:col-span-2">
          <label class="block text-xs font-semibold text-zinc-600 mb-1">Bank Details</label>
          <input id="set-bank" ${ed ? '' : 'disabled'} value="${esc(s.bankDetails || '')}" class="w-full px-3 py-2 border border-zinc-300 rounded-xl disabled:bg-zinc-100" />
        </div>
        <div class="sm:col-span-2">
          <label class="block text-xs font-semibold text-zinc-600 mb-1">Terms & Conditions</label>
          <textarea id="set-terms" rows="4" ${ed ? '' : 'disabled'} class="w-full px-3 py-2 border border-zinc-300 rounded-xl disabled:bg-zinc-100">${esc(s.terms || '')}</textarea>
        </div>
      </div>

      ${ed
        ? `<button onclick="saveSet()" class="px-5 py-2.5 rounded-xl bg-brand-red hover:bg-brand-redDark text-white font-bold transition shadow-sm">Save Settings</button>`
        : '<div class="text-xs text-zinc-500">Only administrators can modify company settings.</div>'}
    </div>
  `;
}

function onLogoPick(input) {
  const file = input.files?.[0];
  if (!file) return;
  if (file.size > 1024 * 1024) return showToast('Please choose a logo image under 1 MB.', 'error');
  const reader = new FileReader();
  reader.onload = () => {
    window._logoDataUrl = reader.result;
    const prev = document.getElementById('set-logo-preview');
    if (prev) prev.innerHTML = `<img src="${reader.result}" class="w-full h-full object-cover" />`;
  };
  reader.readAsDataURL(file);
}

function clearLogo() {
  window._logoDataUrl = '';
  const prev = document.getElementById('set-logo-preview');
  if (prev) prev.innerHTML = `<img src="/logo.svg" alt="Ghartile" class="w-full h-full object-cover" />`;
}

async function saveSet() {
  const body = {
    companyName: document.getElementById('set-name').value.trim(),
    tagline: document.getElementById('set-tagline').value.trim(),
    gstin: document.getElementById('set-gstin').value.trim(),
    phone: document.getElementById('set-phone').value.trim(),
    email: document.getElementById('set-email').value.trim(),
    taxMode: document.getElementById('set-taxmode').value,
    address: document.getElementById('set-addr').value.trim(),
    defaultGst: (() => { const v = document.getElementById('set-gst').value; return v !== '' && Number.isFinite(Number(v)) ? Math.min(100, Math.max(0, Number(v))) : 18; })(),
    quotePrefix: document.getElementById('set-prefix').value.trim() || 'QT',
    validDays: Number(document.getElementById('set-valid').value) || 15,
    bankDetails: document.getElementById('set-bank').value.trim(),
    terms: document.getElementById('set-terms').value,
    logoDataUrl: window._logoDataUrl || ''
  };
  try {
    await api('/api/settings', { method: 'PUT', body });
    await loadAllData();
    showToast('Settings saved!');
    render();
  } catch (e) { showToast(e.message, 'error'); }
}

bootstrapApp();
