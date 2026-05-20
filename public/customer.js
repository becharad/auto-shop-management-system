/**
 * customer.js
 * Last Revised: 2025-10-11 (hotfix: safe date parsing in recentWorkSummary)
 */

(function () {
  // ---------- Helpers ----------
  async function safeFetchJson(url, opts = {}) {
    try {
 const headers = { ...(opts.headers||{}), ...(window.Auth?.csrf ? {'X-CSRF': window.Auth.csrf} : {}) };
const res = await fetch(url, { cache:'no-store', credentials:'same-origin', headers, ...opts });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const txt = await res.text();
      try { return JSON.parse(txt || 'null'); } catch { return null; }
    } catch (e) { console.warn('fetch failed', url, e); return null; }
  }
 
// ---------- Data ----------
async function loadAgreements() {
  // try live PHP first
  const fromApi = await safeFetchJson('/api/agreements.php');
  if (Array.isArray(fromApi)) return fromApi;

  // fallback for static / public runs
  const fromFile = await safeFetchJson('/agreements.json');
  if (Array.isArray(fromFile)) return fromFile;

  return [];
}

  function diffYears(fromISO, toDate = new Date()) {
    if (!fromISO) return '';
    const d = new Date(fromISO);
    if (isNaN(d)) return '';
    let y = toDate.getFullYear() - d.getFullYear();
    const m = toDate.getMonth() - d.getMonth();
    if (m < 0 || (m === 0 && toDate.getDate() < d.getDate())) y--;
    return y < 0 ? '' : String(y);
  }

  // --- NEW: safe date helpers ---
  function parseDateSafe(v) {
    if (v == null || v === '') return null;
    // allow numeric timestamps or ISO-ish strings
    const n = typeof v === 'number' ? v : Date.parse(v);
    const d = new Date(n);
    return isNaN(d) ? null : d;
  }

  // Prefer true activity/order fields from your WO model
function woWhen(w) {
  // order: most definitive → least
  const v = w?.departureDate || w?.updatedAt || w?.dueDate || w?.arrivalAt || w?.createdAt;
  const d = parseDateSafe(v);
  return d || new Date(0);
}

  function ymd(d) {
    // returns YYYY-MM-DD without using toISOString()
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function migrateName(c) {
    if ((!c.firstName && !c.lastName) && c.name) {
      const parts = String(c.name).trim().split(/\s+/);
      c.firstName = parts.shift() || '';
      c.lastName  = parts.join(' ');
    }
  }
  function normalizeAddress(c) {
    const a = c.address;
    if (!a) { c.address = { street:'', city:'', state:'', zip:'' }; return; }
    if (typeof a === 'string') { c.address = { street:a, city:'', state:'', zip:'' }; return; }
    c.address = {
      street: a.street || a.line1 || a.address1 || a.addr || '',
      city: a.city || '',
      state: a.state || '',
      zip: a.zip || a.postalCode || '',
    };
  }
  function fullName(c) {
    const s = [c.firstName||'', c.lastName||''].filter(Boolean).join(' ').trim();
    return s || (c.name || '(unnamed)');
  }
  function oneLineContact(c) {
    const email = (c.email || '').trim();
    const phone = (c.phone || c.mobile || '').trim();
    return [email, phone].filter(Boolean).join(' · ') || '—';
  }
 function linkedAssetIdsForCustomer(c, assets) {
  const cid = c.id || c.customerId;
  const owned = (Array.isArray(assets) ? assets : [])
    .filter(a => cid && (a.customerId === cid || a.customer_id === cid))
    .map(a => a.id || a.assetId || a.asset_id)
    .filter(Boolean);
  const fallback = Array.isArray(c.linkedAssetIds) ? c.linkedAssetIds : [];
  return Array.from(new Set([ ...owned, ...fallback ].filter(Boolean)));
}


function recentWorkSummary(c, assets, workorders) {
  const la = new Set(linkedAssetIdsForCustomer(c, assets));
  const custId = c.id || c.customerId || null;

  // Match by asset OR by customer as a fallback
  const matches = (Array.isArray(workorders) ? workorders : [])
    .filter(w =>
      la.has(w.assetId) ||
      la.has(w.asset_id) ||
      (custId && (w.customerId === custId || w.customer_id === custId))
    )
    .map(w => ({ w, t: woWhen(w).getTime() }))
    .sort((a, b) => b.t - a.t);

  if (!matches.length || matches[0].t <= 0) return '—';

  const top = matches[0].w;
  const when = ymd(woWhen(top));
  const title = top.summary || top.title || top.id || 'Work';
  return `${title} (${when})`;
}

  // ---------- State ----------
  const tableBody   = document.querySelector('#tbody');
  const searchInput = document.querySelector('#q');
  const countPill   = document.querySelector('#countPill');
  const filteredInfo= document.querySelector('#filteredInfo');

  let store = { customers: [], assets: [], workorders: [] };

  // ---------- Data ----------
  async function loadCustomers() {
    return (await safeFetchJson('/api/customers.php')) || (await safeFetchJson('/customers.json')) || [];
  }
  async function loadAssets() {
    return (await safeFetchJson('/api/assets.php')) || (await safeFetchJson('/assets.json')) || [];
  }
  async function loadWorkorders() {
    return (await safeFetchJson('/api/workorders.php')) || (await safeFetchJson('/workorders.json')) || [];
  }

  // ---------- Render ----------
function render(customers, q = '') {
  countPill.textContent = `${customers.length} customer${customers.length===1?'':'s'}`;
  filteredInfo.textContent = q ? `Filtered by “${q}”` : 'Showing all';

  tableBody.innerHTML = customers.map(c => {
    migrateName(c); normalizeAddress(c);
    const name   = fullName(c);
    const contact= oneLineContact(c);
    const years  = diffYears(c.started || c.startedOn || c.customerStarted || null);
    const assetsCount = linkedAssetIdsForCustomer(c, store.assets).length;
    const work   = recentWorkSummary(c, store.assets, store.workorders);

    // NEW: find most recent agreement for this customer
    const agreements = Array.isArray(store.agreements) ? store.agreements : [];
    const cid = c.id || c.customerId;
    const ags = agreements
      .filter(a => a.customerId === cid)
      .sort((a,b) => new Date(b.updatedAt || b.sentAt || b.createdAt || 0) - new Date(a.updatedAt || a.sentAt || a.createdAt || 0));
    const latest = ags[0] || null;
    const agLabel = latest
      ? `${latest.status || 'sent'} ${ (latest.signedAt || latest.sentAt || latest.createdAt || '').slice(0,10) }`
      : '—';

    return `
      <tr>
        <td>
          <div><strong>${name}</strong></div>
          <div class="muted" style="font-size:12px">${c.id || ''}${years ? ' · '+years+'y loyal' : ''}</div>
        </td>
        <td>${contact}</td>
        <td>${assetsCount || 0}</td>
        <td>${work}</td>
        <td>${agLabel}</td>
        <td class="col-actions">
          <button class="btn" data-edit="${c.id || ''}">Edit</button>
          <button class="btn" data-agreement="${c.id || ''}">Agreement</button>
        </td>
      </tr>
    `;
  }).join('') || `<tr><td colspan="6" class="muted">No customers found.</td></tr>`;

  tableBody.querySelectorAll('button[data-edit]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-edit');
      window.openCustomerDrawer(id || null);
    });
  });

  // NEW
  tableBody.querySelectorAll('button[data-agreement]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-agreement');
      if (window.openAgreementRequest) window.openAgreementRequest(id);
    });
  });
}


  function applySearch(customers, q) {
    if (!q) return customers;
    const needle = q.trim().toLowerCase();
    return customers.filter(c => {
      migrateName(c); normalizeAddress(c);
      const hay = [
        c.id, c.name, c.firstName, c.lastName, c.email, c.phone, c.mobile,
        c.address?.street, c.address?.city, c.address?.state, c.address?.zip
      ].map(x => (x||'').toString().toLowerCase()).join(' ');
      return hay.includes(needle);
    });
  }

  // ---------- Reload (exposed globally for watcher) ----------
async function reload() {
  const [customers, assets, workorders, agreements] = await Promise.all([
    loadCustomers(),
    loadAssets(),
    loadWorkorders(),
    loadAgreements()
  ]);
  store.customers  = Array.isArray(customers)  ? customers  : [];
  store.assets     = Array.isArray(assets)     ? assets     : (assets?.items || []);
  store.workorders = Array.isArray(workorders) ? workorders : [];
  store.agreements = Array.isArray(agreements) ? agreements : [];

  const q = (searchInput.value || '').trim();
  render(applySearch(structuredClone(store.customers), q), q);
}

  window.reload = reload;

  // ---------- Wire controls ----------
  const btnNew     = document.querySelector('#btnNew');
  const btnReload  = document.querySelector('#btnReload');
  const btnExport  = document.querySelector('#btnExport');
  const importFile = document.querySelector('#importFile');

  if (btnNew)    btnNew.addEventListener('click', () => window.openCustomerDrawer(null));
  if (btnReload) btnReload.addEventListener('click', reload);
  if (btnExport) btnExport.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(store.customers, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `customers-export-${new Date().toISOString().slice(0,10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
  if (importFile) importFile.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    let data = [];
    try { data = JSON.parse(text) } catch { alert('Invalid JSON'); return; }
    store.customers = Array.isArray(data) ? data : [];
    const q = (searchInput.value || '').trim();
    render(applySearch(structuredClone(store.customers), q), q);
  });

  if (searchInput) searchInput.addEventListener('input', () => {
    const q = (searchInput.value || '').trim();
    render(applySearch(structuredClone(store.customers), q), q);
  });

  

  // ---------- Init ----------
  document.getElementById('year')?.append(new Date().getFullYear());
  reload();

  document.addEventListener('relia:customers:saved', reload);
  document.addEventListener('relia:customers:deleted', reload);

  
})();
