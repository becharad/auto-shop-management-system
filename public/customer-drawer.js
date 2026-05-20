/* ============================================================================
 * ReliaPro — customer-drawer.js
 * Unified functional drawer (aligned to asset-drawer pattern)
 *   - Right-slide panel, centered header tabs (Details | Linked)
 *   - Linked-asset chips + vacancy picker
 *   - All WRITES restricted to /api/customer.php  (-> /data/customers.json)
 *   - NO writes to assets at all (read-only asset list)
 *   - Fully mobile responsive; light/dark aware
 *
 * Dependencies (reads ok; writes only to customer.php):
 *   • READ:  /api/customers.php, /api/assets.php
 *   • WRITE: /api/customer.php   (only)
 *   • /public/styles.css
 *
 * Last Revised: 2025-10-12 — writes restricted to /data/customers.json only
 * ========================================================================== */
(function () {
  try { delete window.CustomerDrawer; } catch {}

  const API = "/api";

/* ------------------ Utilities ------------------ */
  const $ = (id) => document.getElementById(id);
  const noStore = (u) => u + (u.includes("?") ? "&" : "?") + "_ts=" + Date.now();
  const toast = (msg) => {
    let t = $("toast");
    if (!t) {
      t = document.createElement("div");
      t.id = "toast";
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.opacity = "1";
    setTimeout(() => (t.style.opacity = "0"), 1500);
  };
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function buildHeaders(extra = {}) {
    const headers = { ...extra };
    if (window.Auth?.csrf) {
      headers["X-CSRF"] = window.Auth.csrf;
    }
    return headers;
  }

  async function safeFetchJson(url, opts = {}) {
    try {
      const headers = buildHeaders(opts.headers || {});
      const res = await fetch(noStore(url), {
        cache: "no-store",
        credentials: "same-origin",
        ...opts,
        headers, // our merged headers (includes X-CSRF if available)
      });
      if (!res.ok) throw new Error(res.status);
      const txt = await res.text();
      return txt ? JSON.parse(txt) : null;
    } catch (e) {
      console.warn("safeFetchJson failed", e);
      return null;
    }
  }

  async function postJson(url, body) {
    return safeFetchJson(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }


  /* ------------------ Mount (asset-drawer parity) ------------------ */
  function mount() {
    if ($("customerDrawer")) return;
    ensurePillStyles();

const wrap = document.createElement("div");
wrap.innerHTML = `
<div id="customerDrawer" class="asset-drawer" aria-hidden="true">
  <div class="scrim" data-close></div>

  <section class="panel" role="dialog" aria-modal="true" aria-labelledby="customerDrawerTitle">
    <div class="panel-header">
      <h4 id="customerDrawerTitle" class="panel-title">Customer</h4>
      <button id="c_closeBtn" class="btn btn-ghost" type="button">Close</button>
    </div>

    <div class="panel-subheader">
      <div class="tabs">
        <button class="tab active" data-tab="details">Details</button>
        <button class="tab" data-tab="linked">Linked</button>
        <button class="tab" data-tab="agreements">Agreements</button>
      </div>
    </div>

    <div class="panel-body">
      <!-- DETAILS -->
      <div id="view-details" class="view" style="display:block">
        <form id="custForm" onsubmit="return false">
          <div class="form-grid">
            <!-- Row 1 -->
            <div>
              <label class="muted" for="c_id">Customer ID</label>
              <input id="c_id" type="text" readonly placeholder="Assigned after save">
            </div>
            <div>
              <label class="muted" for="c_started">Customer Started</label>
              <input id="c_started" type="date">
            </div>

            <!-- Row 2 -->
            <div>
              <label class="muted" for="c_first">First Name</label>
              <input id="c_first" type="text" placeholder="First">
            </div>
            <div>
              <label class="muted" for="c_last">Last Name</label>
              <input id="c_last" type="text" placeholder="Last">
            </div>

            <!-- Row 3 -->
            <div>
              <label class="muted" for="c_email">Email</label>
              <input id="c_email" type="email" placeholder="alex.carter@example.com">
            </div>
            <div>
              <label class="muted" for="c_phone">Phone</label>
              <input id="c_phone" type="text" placeholder="(555) 201-0101">
            </div>

            <!-- Row 4 -->
            <div>
              <label class="muted" for="c_mobile">Mobile</label>
              <input id="c_mobile" type="text" placeholder="(555) 401-0101">
            </div>
            <div>
              <label class="muted" for="c_years">Years Loyal</label>
              <input id="c_years" type="text" readonly placeholder="Auto-calculated">
            </div>

            <!-- Row 5 -->
            <div>
              <label class="muted" for="c_street">Street</label>
              <input id="c_street" type="text" placeholder="123 Main St">
            </div>
            <div>
              <label class="muted" for="c_city">City</label>
              <input id="c_city" type="text" placeholder="Springfield">
            </div>

            <!-- Row 6 -->
            <div>
              <label class="muted" for="c_state">State</label>
              <input id="c_state" type="text" placeholder="CA">
            </div>
            <div>
              <label class="muted" for="c_zip">Zip</label>
              <input id="c_zip" type="text" placeholder="94107">
            </div>
          </div>

          <div class="actions">
            <a id="c_view" class="btn" target="_blank" rel="noopener">View</a>
            <div style="flex:1"></div>
            <button id="c_delete" class="btn btn-danger" type="button">Delete</button>
            <button id="c_save" class="btn btn-primary" type="button">Save</button>
          </div>
        </form>
      </div>

      <!-- LINKED -->
      <div id="view-linked" class="view" style="display:none">
        <section class="card">
          <h4 style="margin:0 0 8px 0;font-size:14px;color:var(--muted)">Linked Assets</h4>
          <div id="c_linkedList" class="chip-list"></div>
          <div style="margin-top:12px">
            <button id="c_addLink" class="btn" type="button">ADD LINK</button>
          </div>
        </section>

        <section id="c_picker" class="card" style="margin-top:12px;display:none">
          <h4 style="margin:0 0 8px 0;font-size:14px;color:var(--muted)">Select Available Assets</h4>
          <input id="c_search" type="text" placeholder="Type to filter…" />
          <div id="c_results" class="list" style="margin-top:8px"></div>
          <div class="actions" style="margin-top:10px">
            <button id="c_pickerClose" class="btn" type="button">Close</button>
          </div>
        </section>
      </div>

      <!-- AGREEMENTS -->
      <div id="view-agreements" class="view" style="display:none">
        <section class="card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <h4 style="margin:0;font-size:14px;color:var(--muted)">Agreements</h4>
            <button id="c_sendAgreement" class="btn btn-sm" type="button">Send Agreement</button>
          </div>
          <div id="c_agreementsList" class="list" style="margin-top:10px"></div>
        </section>
      </div>
    </div>
  </section>
</div>`;
document.body.appendChild(wrap.firstElementChild);

    // Generic panel behaviors
    const drawer = $("customerDrawer");
    const scrim = drawer.querySelector(".scrim");
    $("c_closeBtn").onclick = close;
    scrim.onclick = (e) => e.target === scrim && close();
    document.addEventListener("keydown", (e) => e.key === "Escape" && drawer.classList.contains("open") && close());

    // Tabs
    drawer.querySelectorAll(".tab").forEach((btn) =>
      btn.addEventListener("click", () => {
        drawer.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const name = btn.dataset.tab;
        $("view-details").style.display = name === "details" ? "block" : "none";
        $("view-linked").style.display  = name === "linked"  ? "block" : "none";
            $("view-agreements").style.display = name === "agreements" ? "block" : "none";
      })
    );

    // Actions
    $("c_save").onclick = save;
    $("c_delete").onclick = del;

    // Picker
    $("c_addLink").onclick = async () => {
      await refreshData();          // refresh customers & assets
      activateTab("linked");
      $("c_picker").style.display = "block";
      $("c_search").value = "";
      renderAssetResults(filterAvailableAssets(""));
      $("c_search").focus();
    };
    $("c_pickerClose").onclick = () => { $("c_picker").style.display = "none"; };
    $("c_search").addEventListener("input", () => {
      renderAssetResults(filterAvailableAssets($("c_search").value));
    });

    wireLinkedPillClicks();
  }

  function activateTab(name) {
    const tabs = Array.from(document.querySelectorAll("#customerDrawer .tab"));
    tabs.forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    $("view-details").style.display = name === "details" ? "block" : "none";
    $("view-linked").style.display  = name === "linked"  ? "block" : "none";
    $("view-agreements").style.display = name === "agreements" ? "block" : "none";
  }

  /* ------------------ State ------------------ */
  let model = {};
  let assets = [];
  let customers = [];
  let pendingLinkIds = new Set();
  let occupiedAssetIds = new Set(); // from customers[].linkedAssetIds ONLY

  /* ------------------ Data model helpers ------------------ */
  function migrateName(m) {
    if ((!m.firstName && !m.lastName) && m.name) {
      const parts = String(m.name).trim().split(/\s+/);
      m.firstName = parts.shift() || "";
      m.lastName  = parts.join(" ");
    }
  }
  function migrateAddress(m) {
    const a = m.address;
    if (!a) { m.address = { street: "", city: "", state: "", zip: "" }; return; }
    if (typeof a === "string") {
      m.address = { street: a, city: "", state: "", zip: "" };
      return;
    }
    m.address = {
      street: a.street || a.line1 || a.address1 || a.addr || "",
      city: a.city || "",
      state: a.state || "",
      zip: a.zip || a.postalCode || "",
    };
  }
  function ensureAddressObject(m) {
    if (!m.address || typeof m.address !== "object") m.address = { street: "", city: "", state: "", zip: "" };
    m.address.street ||= ""; m.address.city ||= ""; m.address.state ||= ""; m.address.zip ||= "";
  }
  function diffYears(fromISO, toDate = new Date()) {
    if (!fromISO) return "";
    const d = new Date(fromISO);
    if (isNaN(d)) return "";
    let y = toDate.getFullYear() - d.getFullYear();
    const m = toDate.getMonth() - d.getMonth();
    if (m < 0 || (m === 0 && toDate.getDate() < d.getDate())) y--;
    return y < 0 ? "" : String(y);
  }
  const uniq = (arr) => Array.from(new Set(arr));

  function currentLinkedAssetIds() {
    const base = Array.isArray(model.linkedAssetIds) ? model.linkedAssetIds : [];
    return Array.from(new Set([ ...base, ...Array.from(pendingLinkIds) ].filter(Boolean)));
  }

  async function refreshData() {
    // READ-ONLY fetches
    const [custs, assetList] = await Promise.all([
      safeFetchJson(`${API}/customers.php`) || [],
      safeFetchJson(`${API}/assets.php`)    || [],
    ]);
    customers = Array.isArray(custs) ? custs : [];
    assets = Array.isArray(assetList) ? assetList : (assetList.items || []);

    // Occupied = union of every customer's linkedAssetIds (customers data only)
    const linkedByAny = customers.flatMap(c => Array.isArray(c.linkedAssetIds) ? c.linkedAssetIds : []);
    occupiedAssetIds = new Set(uniq(linkedByAny.filter(Boolean)));
  }

  /* ------------------ Linked chips & picker ------------------ */
  function getLinkedWrap() {
    return document.getElementById("c_linkedList") || document.getElementById("linked-assets");
  }

  function renderLinkedChips() {
    const wrap = getLinkedWrap();
    if (!wrap) return;

    const ids = currentLinkedAssetIds();
    const linked = ids.map(id => assets.find(a => (a.id || a.assetId) === id)).filter(Boolean);

    if (!linked.length) {
      wrap.innerHTML = `<div class="muted">No assets linked yet.</div>`;
      return;
    }

    wrap.innerHTML = linked.map(a => {
      const aid  = a.id || a.assetId;
      const name = a.name || aid;
      const url  = `asset.html?assetId=${encodeURIComponent(aid)}&id=${encodeURIComponent(aid)}`;
      return `
        <span class="pill pill-link pill-lg" data-pill="${esc(aid)}">
          <a class="pill-link-anchor" href="${url}" data-href="${url}" data-id="${esc(aid)}" title="Open asset" style="text-decoration:none;">
            ${esc(name)}
          </a>
          <button class="pill-x" type="button" data-remove="${esc(aid)}" aria-label="Remove link" title="Remove link">×</button>
        </span>`;
    }).join("");
  }

  function wireLinkedPillClicks() {
    const wrap = getLinkedWrap();
    if (!wrap) return;
    if (wrap.dataset.linkClicks === "1") return;
    wrap.dataset.linkClicks = "1";

    wrap.addEventListener("click", async (e) => {
      // Remove link
      const rm = e.target.closest("button.pill-x[data-remove]");
      if (rm) {
        e.preventDefault();
        e.stopPropagation();
        const assetId = rm.getAttribute("data-remove");
        const asset   = assets.find(a => (a.id||a.assetId) === assetId);
        const assetName = asset?.name || assetId;
        const custName = [model.firstName, model.lastName].filter(Boolean).join(" ")
                      || model.name || model.id || "Customer";
        if (!window.confirm(`Remove link: "${assetName}" from ${custName}?`)) return;

        // Optimistic UI
        const pill = wrap.querySelector(`[data-pill="${CSS.escape(assetId)}"]`);
        if (pill) pill.remove();

        await unlinkAssetFromCustomer(assetId);
        await refreshData();
        renderLinkedChips();
        document.dispatchEvent(new CustomEvent("relia:customers:saved", { detail: { customer: model } }));
        return;
      }

      // Open asset
      const a = e.target.closest("a.pill-link-anchor,[data-href]");
      if (a) {
        e.preventDefault();
        const href = a.getAttribute("href") || a.getAttribute("data-href");
        if (window.CustomerDrawer?.close) { try { window.CustomerDrawer.close(); } catch {} }
        location.href = href;
      }
    });
  }

function filterAvailableAssets(q = "", options = {}) {
  const { vacantOnly = false } = options;
  const needle = q.trim().toLowerCase();
  const already = new Set(currentLinkedAssetIds());

  return assets.filter(a => {
    const id = a.id || a.assetId;

    // Never show ones already linked to THIS customer
    if (already.has(id)) return false;

    // Optional: only show truly vacant assets (linked to nobody else)
    if (vacantOnly && occupiedAssetIds.has(id)) return false;

    if (!needle) return true;
    const hay = `${a.name || ""} ${id || ""} ${a.type || ""}`.toLowerCase();
    return hay.includes(needle);
  });
}


  function renderAssetResults(list) {
    const box = $("c_results");
    if (!list.length) { box.innerHTML = `<div class="wo-muted">No available assets match your search.</div>`; return; }
    box.innerHTML = list.map(a => {
      const id = a.id || a.assetId;
      const name = a.name || id || "(unnamed)";
      return `
        <div class="row-line" data-row="${esc(id)}" style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px dashed var(--hairline)">
          <div>
            <div><strong>${esc(name)}</strong></div>
            <div class="muted">${esc(id || "")}</div>
          </div>
          <div>
            <button class="btn" data-add="${esc(id)}">[+ ${esc(name)}]</button>
          </div>
        </div>`;
    }).join("");

    box.querySelectorAll("button[data-add]").forEach(b => {
      b.onclick = async () => {
        const assetId = b.getAttribute("data-add");

        // Optimistic UI
        const row = b.closest(".row-line");
        if (row) { row.style.opacity = ".5"; setTimeout(() => row.remove(), 120); }
        pendingLinkIds.add(assetId);
        renderLinkedChips();

        // Persist to customer (ONLY) so UI reflects immediately
        const curr = Array.isArray(model.linkedAssetIds) ? model.linkedAssetIds.slice() : [];
        if (!curr.includes(assetId)) curr.push(assetId);

        const saved = await postJson(`${API}/customer.php`, { ...model, linkedAssetIds: curr });
        if (saved) model = saved;

        // Refresh occupancy from customers only
        await refreshData();
        renderLinkedChips();
        toast("Asset linked");
      };
    });
  }

  /* ------------------ Open / Close ------------------ */
  async function open(id = null) {
    mount();

    // show panel
    const d = $("customerDrawer");
    d.classList.add("open");
    d.setAttribute("aria-hidden", "false");
    document.body.classList.add("rp-modal-lock");

    // 1) load this customer
    model = id
      ? (await safeFetchJson(`${API}/customer.php?id=${encodeURIComponent(id)}`)) || {}
      : {};
    migrateName(model);
    migrateAddress(model);
    ensureAddressObject(model);
    pendingLinkIds.clear();

    // 2) refresh customers/assets (needed for linked chips + occupancy)
    await refreshData();

    // 3) load ALL agreements (same pattern as customer.js)
    //    then filter locally by this customer's id (forgiving)
    const allAgs = (await safeFetchJson(`${API}/agreements.php`)) || [];
    const cid = (model.id || model.customerId || "").trim();
    const custAgreements = cid
      ? allAgs
          .filter((a) => {
            const ax = (a.customerId || a.customer_id || "").trim();
            return ax === cid;
          })
          // newest first (same idea as page)
          .sort(
            (a, b) =>
              new Date(b.updatedAt || b.sentAt || b.createdAt || 0) -
              new Date(a.updatedAt || a.sentAt || a.createdAt || 0)
          )
      : [];

    // 4) render agreements tab
    renderAgreements(custAgreements);

    // 5) fill form
    $("customerDrawerTitle").textContent = model.id ? `Edit Customer` : "New Customer";
    $("c_id").value = model.id || "";
    $("c_first").value = model.firstName || "";
    $("c_last").value = model.lastName || "";

    const started = model.started || model.customerStarted || model.startedOn || "";
    $("c_started").value = started ? String(started).slice(0, 10) : "";
    $("c_years").value = diffYears($("c_started").value);

    // contact
    $("c_email").value = model.email || "";
    $("c_phone").value = model.phone || "";
    $("c_mobile").value = model.mobile || "";

    // address
    $("c_street").value = model.address?.street || "";
    $("c_city").value = model.address?.city || "";
    $("c_state").value = model.address?.state || "";
    $("c_zip").value = model.address?.zip || "";

    // view link
    $("c_view").href = "customer.html?id=" + encodeURIComponent(model.id || "");

    // linked assets
    renderLinkedChips();

    // focus
    setTimeout(() => ($("c_first").value ? $("c_last") : $("c_first")).focus(), 0);
  }

  function openCreate() {
    return open(null);
  }

  function close() {
    const d = $("customerDrawer");
    if (!d) return;
    d.classList.remove("open");
    d.setAttribute("aria-hidden", "true");
    document.body.classList.remove("rp-modal-lock");
  }

 

 async function save() {
  const isNew = !model.id;
  const startedInput = $("c_started").value.trim();

  const payload = {
    ...model,
    id: model.id,
    firstName: $("c_first").value.trim(),
    lastName : $("c_last").value.trim(),
    email    : $("c_email").value.trim(),
    phone    : $("c_phone").value.trim(),
    mobile   : $("c_mobile").value.trim(),
    address  : {
      street: $("c_street").value.trim(),
      city  : $("c_city").value.trim(),
      state : $("c_state").value.trim(),
      zip   : $("c_zip").value.trim(),
    },
    // On create with blank field, send null and let server stamp created;
    // we’ll immediately follow-up and set started = created (YYYY-MM-DD).
    started: startedInput || null,
  };

  const joined = [payload.firstName, payload.lastName].filter(Boolean).join(" ").trim();
  if (joined) payload.name = joined;

  // WRITE ONLY TO /api/customer.php -> /data/customers.json
  const saved = await postJson(`${API}/customer.php`, payload);
  if (!saved || (!saved.id && !payload.id)) { toast("Save failed"); return; }

  model = { ...saved };
  $("c_id").value = model.id || "";

  // If this was a brand-new record and the user didn't choose a date,
  // set started = created (date portion) and persist it.
  if (isNew && !startedInput && saved.created) {
    const createdDay = String(saved.created).slice(0, 10); // YYYY-MM-DD
    if (createdDay) {
      const savedStarted = await postJson(`${API}/customer.php`, { ...model, started: createdDay });
      if (savedStarted) {
        model = savedStarted;
        $("c_started").value = createdDay;
        $("c_years").value = diffYears(createdDay);
      }
    }
  }

  // Persist any staged links to customer only
  if (pendingLinkIds.size) {
    const merged = uniq([ ...(Array.isArray(model.linkedAssetIds) ? model.linkedAssetIds : []), ...Array.from(pendingLinkIds) ]);
    const saved2 = await postJson(`${API}/customer.php`, { ...model, linkedAssetIds: merged });
    if (saved2) model = saved2;
  }

  await refreshData();
  renderLinkedChips();
  $("c_picker").style.display = "none";
  pendingLinkIds.clear();

  toast("Customer saved");
  document.dispatchEvent(new CustomEvent("relia:customers:saved", { detail: { customer: model } }));
}
// ---- tiny format helpers (add once) ----
function typeLabel(t){
  t = (t||'').toLowerCase();
  if (t === 'direction_to_pay') return 'Direction to Pay';
  return 'Repair';
}
function carLabel(v){
  if (!v) return '';
  const year = v.year ? String(v.year) : '';
  const make = v.make || '';
  const model = v.model || '';
  const plate = v.plate ? ` (${v.plate}${v.plate_state ? ' ' + v.plate_state : ''})` : '';
  const name = [year, make, model].filter(Boolean).join(' ').trim();
  return name ? (name + plate) : plate.slice(1, -1); // keep plate if no name
}
function sentAtLabel(s){
  if (!s) return '—';
  try {
    const d = new Date(s);
    return d.toLocaleString(undefined, { year:'numeric', month:'2-digit', day:'2-digit', hour:'numeric', minute:'2-digit' });
  } catch { return s; }
}
function titleFor(ag){
  return [ag.id || '—', typeLabel(ag.type), carLabel(ag.vehicle), sentAtLabel(ag.sentAt)].filter(Boolean).join(' \u2013 ');
}

// inside /public/customer-drawer.js
function renderAgreements(list) {
  const box = document.getElementById("c_agreementsList");
  if (!box) return;

  if (!Array.isArray(list) || !list.length) {
    box.innerHTML = `<div class="muted">No agreements yet.</div>`;
    return;
  }

  const rows = list.map((ag) => {
    const status = (ag.status || "unknown").toUpperCase();
    const badgeColor =
      ag.status === "signed"
        ? "var(--success,#16a34a)"
        : ag.status === "sent"
        ? "var(--accent,#2563eb)"
        : "var(--muted,#6b7280)";

    const title = titleFor(ag); // ID – Type – Car – SentAt
    const token = ag.linkToken || ag.token || "";
    const viewHref = token ? `/public/agreement.html?token=${encodeURIComponent(token)}&theme=light` : null;

    return `
      <div class="row-line" style="display:flex;flex-direction:column;gap:6px;padding:8px 0;border-bottom:1px dashed var(--hairline,#e2e8f0);">
        <div style="display:flex;justify-content:space-between;gap:10px;align-items:center;">
          <div>
            <div style="font-weight:700">${title}</div>
            <div class="muted" style="font-size:12px">To: ${esc(ag.target || ag.customerEmail || "—")}</div>
          </div>
          <div>
            <span style="display:inline-block;padding:3px 9px;border-radius:999px;background:${badgeColor};color:white;font-size:11px;">${status}</span>
          </div>
        </div>

        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${
            viewHref
              ? `<a class="btn btn-sm" target="_blank" rel="noopener" href="${viewHref}">View</a>`
              : `<button class="btn btn-sm" disabled title="Missing link">View</button>`
          }
          <button class="btn btn-sm" data-resend="${esc(ag.id || "")}" data-target="${esc(ag.target || ag.customerEmail || "")}">Resend</button>
        </div>
      </div>
    `;
  });

  box.innerHTML = rows.join("");

  // Wire "Resend" buttons (delegated once)
  if (!box.dataset.resendWired) {
    box.addEventListener("click", async (e) => {
      const btn = e.target.closest("button[data-resend]");
      if (!btn) return;

      const id = btn.getAttribute("data-resend");
      const target = btn.getAttribute("data-target") || "";

      btn.disabled = true;
      const orig = btn.textContent;
      try {
        const r = await fetch("/api/agreements.php", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "resend", id, target })
        });
        if (!r.ok) throw new Error("HTTP " + r.status);
        await r.json(); // not used, but validates success
        btn.textContent = "Resent ✓";
        toast("Agreement resent");
        setTimeout(() => { btn.textContent = orig; btn.disabled = false; }, 1400);
      } catch (err) {
        btn.disabled = false;
        alert("Resend failed: " + (err?.message || err));
      }
    });
    box.dataset.resendWired = "1";
  }
}

  // global: send agreement from drawer
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("#c_sendAgreement");
    if (!btn) return;

    if (!window.openAgreementRequest) {
      alert("customer-agreement.js not loaded");
      return;
    }

    if (!model.id) {
      alert("Save the customer first.");
      return;
    }

    window.openAgreementRequest(model.id);
  });

  async function del() {
    if (!model.id) { close(); return; }
    // DELETE against customers only
    const ok = await safeFetchJson(`${API}/customer.php?id=${encodeURIComponent(model.id)}`, { method: "DELETE" });
    if (!ok) { toast("Delete failed"); return; }
    toast("Customer deleted");
    document.dispatchEvent(new CustomEvent("relia:customers:deleted", { detail: { id: model.id } }));
    close();
  }

  // Live update Years Loyal
  document.addEventListener("input", (e) => {
    if (e.target && e.target.id === "c_started") $("c_years").value = diffYears($("c_started").value);
  });

  // Public API
  window.CustomerDrawer = { open, openCreate, close };
  window.openCustomerDrawer = (id) => window.CustomerDrawer.open(id);

  // Safety cleanup on DOM ready
  window.addEventListener("DOMContentLoaded", () => {
    const d = $("customerDrawer");
    if (d?.classList.contains("open")) { d.classList.remove("open"); d.setAttribute("aria-hidden","true"); }
    document.body.classList.remove("rp-modal-lock");
  });

  /* ------------------ Local helpers ------------------ */
  function ensurePillStyles() {
    if (document.getElementById("cust-pill-styles")) return;
    const css = document.createElement("style");
    css.id = "cust-pill-styles";
    css.textContent = `
      .pill-link.pill-lg{display:inline-flex;align-items:center;gap:8px;padding:8px 14px;border-radius:999px;font-size:14px;line-height:1.1;text-decoration:none;}
      .pill-link-anchor{text-decoration:none;color:var(--text);}
      .pill-x{border:none;background:transparent;cursor:pointer;font-weight:700;font-size:16px;line-height:1;color:var(--text);opacity:.65;}
      .pill-x:hover,.pill-x:focus{opacity:1;}
      .pill-x:focus{outline:2px solid color-mix(in oklab, var(--primary) 40%, transparent); outline-offset:2px; border-radius:6px;}
    `;
    document.head.appendChild(css);
  }

  async function unlinkAssetFromCustomer(assetId) {
    // Remove from staged adds (if any) and from the saved customer record
    if (pendingLinkIds && pendingLinkIds.delete) pendingLinkIds.delete(assetId);

    const current = Array.isArray(model.linkedAssetIds) ? model.linkedAssetIds : [];
    const next = current.filter(id => id !== assetId);
    const updated = await postJson(`${API}/customer.php`, { ...model, linkedAssetIds: next });
    if (updated) model = updated;

    // Refresh lists so picker availability updates (customers-only occupancy)
    await refreshData();
  }
})();
