/* ============================================================================
 * ReliaPro — asset-drawer.js
 * Vehicle-optimized drawer w/ searchable dropdown popovers + VIN decoder wand
 *
 * - Details | Media tabs (media unchanged)
 * - Auto-name wand (SVG) — on/off
 * - NEW: VIN Decode wand -> calls NHTSA VPIC DecodeVin and populates fields
 * - Owner chips + picker (unchanged)
 * - Dropdowns from /input_data/* with graceful fallbacks
 * - Dropdowns are real dropdowns w/ chevron + search-in-popover
 *
 * Dependencies:
 *   READ:  /api/assets.php, /api/asset.php, /api/customers.php
 *   WRITE: /api/assets.php, /api/customer.php
 *   DATA:  /input_data/states.json, /input_data/vehicle-options.json
 *   CSS :  /public/styles.css  (uses tokens: --panel,--hairline,--text,--hover,
 *                              --accent,--accent-ghost,--muted,--focus)
 *
 * Last Revised: 2025-10-13 — VIN magic wand decode + search-popover dropdowns
 * ========================================================================== */
(function () {
  if (window.AssetDrawer) return;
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
    setTimeout(() => (t.style.opacity = "0"), 1800);
  };
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const fmt = (n) => {
    const v = Number(n);
    if (!isFinite(v)) return "";
    if (v < 1024) return v + " B";
    if (v < 1048576) return (v / 1024).toFixed(1) + " KB";
    return (v / 1048576).toFixed(1) + " MB";
  };
  const relia = (u) => {
    if (!u) return "";
    u = String(u);
    if (u.startsWith("/")) return u;
    if (u.startsWith("uploads/")) return "/" + u;
    return u;
  };
  function normalizeMediaUrl(u) {
  if (!u) return "";
  const s = String(u).trim();
  if (/^https?:\/\//i.test(s)) return s;          // already absolute
  const clean = s.replace(/^[./]+/, "");           // strip leading ./ or /
  return "/" + clean;                              // root-relative
}

// REPLACE: safeFetchJson + postJson
async function safeFetchJson(url, opts = {}) {
  const init = {
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { 'Accept': 'application/json', ...(opts.headers || {}) },
    ...opts,
  };
  try {
    const r = await fetch(noStore(url), init);
    if (!r.ok) throw new Error(r.status);
    const txt = await r.text();
    return txt ? JSON.parse(txt) : null;
  } catch { return null; }
}

  // CSRF helper (fetches once if window.Auth is missing)
  async function getCsrf() {
    const existing = (window.Auth && window.Auth.csrf) || null;
    if (existing) return existing;
    try {
      const r = await fetch('/api/auth.php?action=session', { cache: 'no-store', credentials: 'same-origin' });
      if (!r.ok) return '';
      const s = await r.json();
      // Cache for later calls
      window.Auth = s;
      return s.csrf || '';
    } catch { return ''; }
  }
async function postJson(url, body) {
  const csrf = (window.Auth && window.Auth.csrf) || window.X_CSRF || '';
  try {
    const r = await fetch(noStore(url), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF": csrf },
      body: JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store"
    });
    if (!r.ok) throw new Error(r.status);
    const txt = await r.text();
    return txt ? JSON.parse(txt) : null;
  } catch { return null; }
}
  /* ------------------ ID Generator ------------------ */
  async function nextAssetId(prefix = "VEH-") {
    try {
      const all = await safeFetchJson(`${API}/assets.php`);
      let max = 0;
      (Array.isArray(all) ? all : []).forEach((a) => {
        const m = String(a.assetId || "").match(/^([A-Z]+-)(\d{4,})$/);
        if (m && m[1] === prefix) max = Math.max(max, parseInt(m[2], 10));
      });
      const n = (max + 1).toString().padStart(4, "0");
      return `${prefix}${n}`;
    } catch { return `${prefix}0001`; }
  }

  /* ------------------ Owner helpers (unchanged) ------------------ */
// REPLACE: findOwnersByAsset
async function findOwnersByAsset(assetId) {
  const owners = [];
  const seen = new Set();
  try {
    const data = await safeFetchJson(`${API}/customers.php`);
    const list = Array.isArray(data) ? data : (data?.items || []);
    list.forEach(c => {
      const cid = c.id || c.customerId;
      if (!cid || seen.has(cid)) return;
      if (Array.isArray(c.linkedAssetIds) && c.linkedAssetIds.includes(assetId)) {
        owners.push(c); seen.add(cid);
      }
    });
  } catch {}

  if (current?.customerId && !seen.has(current.customerId)) {
    try {
      const cust = await safeFetchJson(`${API}/customer.php?id=${encodeURIComponent(current.customerId)}`);
      if (cust) owners.unshift(cust);
    } catch { owners.unshift({ id: current.customerId }); }
  }
  return owners;
}

  async function renderOwnerChips() {
    const row = $("ownerChipRow");
    if (!row) return;
    row.innerHTML = "";
    const aid = current?.assetId || $("a_assetId")?.value || "";
    if (!aid) { row.innerHTML = `<span class="pill muted">Vacant</span>`; return; }
    const owners = await findOwnersByAsset(aid);
    if (!owners.length) { row.innerHTML = `<span class="pill muted">Vacant</span>`; return; }
    owners.forEach(c => {
      const cid = c.id || c.customerId || '';
      const name = [c.firstName, c.lastName].filter(Boolean).join(" ") || c.name || cid || 'Customer';
      const url = `/public/customers.html?customerId=${encodeURIComponent(cid)}`;
      const pill = document.createElement("span");
      pill.className = "pill pill-link pill-lg";
      pill.dataset.pill = cid;
      pill.innerHTML = `
        <a class="pill-link-anchor" href="${url}" target="_blank" title="Open customer">${esc(name)} (${esc(cid)})</a>
        <button class="pill-x" type="button" aria-label="Unlink owner" title="Unlink">×</button>
      `;
      pill.querySelector(".pill-x").onclick = () => unlinkOwner(cid);
      row.appendChild(pill);
    });
  }
  async function unlinkOwner(cid) {
    const aid = current?.assetId || $("a_assetId")?.value || "";
    if (!aid || !cid) return;
    try {
      const custRes = await fetch(noStore(`${API}/customer.php?id=${encodeURIComponent(cid)}`));
      if (custRes.ok) {
        const cust = await custRes.json();
        const next = Array.isArray(cust.linkedAssetIds) ? cust.linkedAssetIds.filter(id => id !== aid) : [];
        await postJson(`${API}/customer.php`, { ...cust, linkedAssetIds: next });
      }
    } catch { }
    if (current?.customerId && (current.customerId === cid)) {
      const saved = await postJson(`${API}/assets.php`, { ...(current || {}), customerId: null });
      if (saved) current = { ...current, customerId: null };
    }
    toast("Owner unlinked");
    renderOwnerChips();
  }

  /* ------------------ Auto Name (Body/Make/Year) ------------------ */
  function autoNameFrom(b, m, y) {
    const parts = [String(y || "").trim(), String(m || "").trim(), String(b || "").trim()].filter(Boolean);
    return parts.join(" ");
  }
  function isAutoNameOn() { return $("a_nameAutoBtn")?.getAttribute("aria-pressed") === "true"; }
  function setAutoName(on) {
    const btn = $("a_nameAutoBtn");
    if (!btn) return;
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.classList.toggle("on", !!on);
    btn.title = on ? "Auto-name ON (Year Make Body)" : "Auto-name OFF";
    if (on) maybeAutoName();
  }

  /* ------------------ Customers cache (unchanged) ------------------ */
  let CUSTOMERS = [];
  async function refreshCustomers() {
    const list = (await safeFetchJson(`${API}/customers.php`)) || [];
    CUSTOMERS = Array.isArray(list) ? list : (list.items || []);
  }
  function displayName(c) {
    const nm = [c.firstName, c.lastName].filter(Boolean).join(" ");
    return nm || c.name || c.id || c.customerId || "Customer";
  }

  /* ------------------ Input Data (dropdowns) ------------------ */
  const FALLBACK_STATES = ["AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DC", "DE", "FL", "GA", "HI", "IA", "ID", "IL", "IN", "KS", "KY", "LA", "MA", "MD", "ME", "MI", "MN", "MO", "MS", "MT", "NC", "ND", "NE", "NH", "NJ", "NM", "NV", "NY", "OH", "OK", "OR", "PA", "PR", "RI", "SC", "SD", "TN", "TX", "UT", "VA", "VI", "VT", "WA", "WI", "WV", "WY"];
  const FALLBACK_VEH = {
    drivetrain: ["FWD", "RWD", "AWD", "4WD"],
    transmission: ["AT", "MT", "CVT", "DCT", "Other"],
    fuelType: ["Gas", "Diesel", "Hybrid", "Plug-in Hybrid", "EV", "CNG", "LPG", "Other"],
    engineType: ["I3", "I4", "I5", "I6", "V6", "V8", "V10", "V12", "Electric", "Hybrid System", "Other"],
    bodyType: ["Sedan", "Hatchback", "Wagon", "Coupe", "Convertible", "SUV", "Crossover", "Truck", "Van", "Other"]
  };
  async function loadInputData() {
    const [states, veh] = await Promise.all([
      safeFetchJson("/input_data/states.json"),
      safeFetchJson("/input_data/vehicle-options.json"),
    ]);
    return {
      states: Array.isArray(states?.states) ? states.states
        : (Array.isArray(states) ? states : FALLBACK_STATES),
      veh: {
        drivetrain: Array.isArray(veh?.drivetrain) ? veh.drivetrain : FALLBACK_VEH.drivetrain,
        transmission: Array.isArray(veh?.transmission) ? veh.transmission : FALLBACK_VEH.transmission,
        fuelType: Array.isArray(veh?.fuelType) ? veh.fuelType : FALLBACK_VEH.fuelType,
        engineType: Array.isArray(veh?.engineType) ? veh.engineType : FALLBACK_VEH.engineType,
        bodyType: Array.isArray(veh?.bodyType) ? veh.bodyType : FALLBACK_VEH.bodyType,
      }
    };
  }
  function ensureOption(select, value) {
    if (!value) return;
    const exists = Array.from(select.options).some(o => o.value === value);
    if (!exists) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = value;
      opt.dataset.custom = "1";
      select.appendChild(opt);
    }
  }
  function fillSelect(id, options, currentVal, placeholder) {
    const sel = $(id);
    if (!sel) return;
    sel.innerHTML = "";
    const ph = document.createElement("option");
    ph.value = "";
    ph.textContent = placeholder || "— Select —";
    sel.appendChild(ph);
    (options || []).forEach(v => {
      const opt = document.createElement("option");
      opt.value = v;
      opt.textContent = v;
      sel.appendChild(opt);
    });
    if (currentVal) {
      ensureOption(sel, currentVal);
      sel.value = currentVal;
    } else {
      sel.value = "";
    }
  }
  async function populateDropdowns(withValuesFrom) {
    const data = await loadInputData();
    fillSelect("a_plateState", data.states, withValuesFrom?.plateState, "State/Prov");
    fillSelect("a_drivetrain", data.veh.drivetrain, withValuesFrom?.drivetrain, "Drivetrain");
    fillSelect("a_trans", data.veh.transmission, withValuesFrom?.transmission || withValuesFrom?.trans, "Transmission");
    fillSelect("a_fuel", data.veh.fuelType, withValuesFrom?.fuel, "Fuel Type");
    fillSelect("a_engine", data.veh.engineType, withValuesFrom?.engineType || withValuesFrom?.engine, "Engine Type");
    fillSelect("a_body", data.veh.bodyType, withValuesFrom?.body, "Body Type");

    // (Re)enhance after options load
    enhanceSearchDropdowns();
  }

  /* ------------------ Search-in-Popover Dropdowns ------------------ */
  function enhanceSearchDropdowns() {
    ["a_body", "a_engine", "a_trans", "a_drivetrain", "a_plateState", "a_fuel"].forEach(id => {
      const sel = $(id);
      if (!sel || sel.dataset.sdEnhanced) return;
      makeSearchDropdown(sel);
    });
  }

  function makeSearchDropdown(selectEl) {
    selectEl.dataset.sdEnhanced = "1";
    selectEl.classList.add("input", "rp-native-select");
    selectEl.style.display = "none";

    const wrap = document.createElement("div");
    wrap.className = "sd-wrap";
    wrap.innerHTML = `
      <button type="button" class="sd-display" aria-haspopup="listbox" aria-expanded="false">
        <span class="sd-label"></span>
        <svg class="sd-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5z"/></svg>
      </button>
      <div class="sd-popover" role="dialog" aria-modal="false">
        <div class="sd-search-row">
          <input type="text" class="sd-search" placeholder="Search..." aria-label="Search options">
        </div>
        <div class="sd-list" role="listbox" tabindex="-1"></div>
      </div>
    `;
    selectEl.after(wrap);

    const btn = wrap.querySelector(".sd-display");
    const label = wrap.querySelector(".sd-label");
    const pop = wrap.querySelector(".sd-popover");
    const input = wrap.querySelector(".sd-search");
    const list = wrap.querySelector(".sd-list");

    function currentText() {
      const opt = selectEl.selectedOptions[0];
      if (!opt || !opt.value) return (selectEl.options[0]?.text || "— Select —");
      return opt.text || opt.value;
    }
    function setLabel() { label.textContent = currentText(); }

    function buildList(filter = "") {
      const needle = filter.trim().toLowerCase();
      list.innerHTML = "";
      const opts = [];
      for (let i = 0; i < selectEl.options.length; i++) {
        const o = selectEl.options[i];
        if (o.value === "") continue; // skip placeholder
        const txt = o.text || o.value;
        if (!needle || txt.toLowerCase().includes(needle)) {
          const row = document.createElement("div");
          row.className = "sd-item";
          row.setAttribute("role", "option");
          row.dataset.value = o.value;
          row.textContent = txt;
          if (o.value === selectEl.value) row.classList.add("selected");
          list.appendChild(row);
          opts.push(row);
        }
      }
      if (!opts.length) {
        const none = document.createElement("div");
        none.className = "sd-empty";
        none.textContent = "No matches";
        list.appendChild(none);
      }
    }

    function open() {
      btn.setAttribute("aria-expanded", "true");
      wrap.classList.add("open");
      pop.style.display = "block";
      buildList("");
      input.value = "";
      setTimeout(() => input.focus(), 0);
    }
    function close(restoreFocus = true) {
      btn.setAttribute("aria-expanded", "false");
      wrap.classList.remove("open");
      pop.style.display = "none";
      if (restoreFocus) btn.focus();
    }

    function commit(val, text) {
      ensureOption(selectEl, val);
      selectEl.value = val;
      setLabel();
      selectEl.dispatchEvent(new Event("input", { bubbles: true }));
      selectEl.dispatchEvent(new Event("change", { bubbles: true }));
      close();
    }

    // Init label
    setLabel();

    // Events
    btn.addEventListener("click", () => (wrap.classList.contains("open") ? close() : open()));
    input.addEventListener("input", () => buildList(input.value));
    list.addEventListener("mousedown", (e) => {
      const item = e.target.closest(".sd-item");
      if (!item) return;
      commit(item.dataset.value, item.textContent);
    });
    document.addEventListener("click", (e) => {
      if (!wrap.contains(e.target) && wrap.classList.contains("open")) {
        // Close quietly; do NOT restore focus to the button
        close(false);
      }
    });

    // Keyboard on popover
    input.addEventListener("keydown", (e) => {
      const items = Array.from(list.querySelectorAll(".sd-item"));
      const active = list.querySelector(".sd-item.active");
      let idx = items.indexOf(active);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        idx = Math.min(idx + 1, items.length - 1);
        items.forEach(x => x.classList.remove("active"));
        if (items[idx]) { items[idx].classList.add("active"); items[idx].scrollIntoView({ block: "nearest" }); }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        idx = Math.max(idx - 1, 0);
        items.forEach(x => x.classList.remove("active"));
        if (items[idx]) { items[idx].classList.add("active"); items[idx].scrollIntoView({ block: "nearest" }); }
      } else if (e.key === "Enter") {
        e.preventDefault();
        const target = list.querySelector(".sd-item.active") || list.querySelector(".sd-item.selected");
        if (target) commit(target.dataset.value, target.textContent);
      } else if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    });
  }

  /* ------------------ Mount ------------------ */
  function mount() {
    if ($("assetDrawer")) return;
    const wrap = document.createElement("div");
    wrap.innerHTML = `
    <style>
      /* --- Dropdown look --- */
      .sd-wrap { position: relative; }
      .sd-display{
        width:100%; text-align:left; background:var(--panel); color:var(--text);
        border:1px solid var(--hairline); border-radius:8px; padding:8px 34px 8px 10px; height:36px;
        cursor:pointer; transition: border-color .15s, box-shadow .15s;
      }
      .sd-display:hover{ border-color: var(--accent); }
      .sd-display:focus{ outline:2px solid var(--focus); outline-offset:2px; }
      .sd-chevron{ position:absolute; right:10px; top:50%; transform:translateY(-50%); width:16px; height:16px; fill:currentColor; opacity:.7 }
      .sd-popover{
        position:absolute; left:0; right:0; top:calc(100% + 4px); z-index:60;
        background:var(--panel); border:1px solid var(--hairline); border-radius:10px;
        box-shadow: 0 10px 30px rgba(0,0,0,.15); display:none;
      }
      .sd-search-row{ padding:8px; border-bottom:1px solid var(--hairline); }
      .sd-search{
        width:100%; background:var(--panel); color:var(--text);
        border:1px solid var(--hairline); border-radius:6px; padding:7px 9px;
      }
      .sd-list{ max-height:260px; overflow:auto; }
      .sd-item, .sd-empty{ padding:8px 10px; cursor:pointer; }
      .sd-item:hover, .sd-item.active{ background: var(--hover); }
      .sd-item.selected{ background: var(--accent-ghost); }
      .sd-empty{ color:var(--muted); cursor:default; }
      @media (max-width: 480px){ .sd-list{ max-height: 320px; } }

      /* Wand buttons (SVG), dark-ready */
      #a_nameAutoBtn, #a_vinDecodeBtn{
        width:26px;height:26px;min-width:26px;min-height:26px;
        display:inline-flex;align-items:center;justify-content:center;
        border:1px solid var(--hairline);border-radius:7px;background:var(--panel);
        line-height:1;cursor:pointer;opacity:.95;color:var(--text);
      }
      #a_nameAutoBtn svg, #a_vinDecodeBtn svg{ width:16px;height:16px; display:block; fill:currentColor }
      #a_nameAutoBtn.on{ box-shadow: inset 0 0 0 2px var(--accent); background: var(--accent-ghost); }
      [data-theme="dark"] #a_nameAutoBtn.on, .dark #a_nameAutoBtn.on, .theme-dark #a_nameAutoBtn.on { color:#fff; }
      #a_vinDecodeBtn[disabled]{ opacity:.6; cursor:progress; }

      .field-row{ display:flex; align-items:center; gap:8px; }
      .field-row .grow{ flex:1 }
      select.input { width:100% }
    </style>
    <div id="assetDrawer" class="asset-drawer" aria-hidden="true">
      <div class="scrim" data-close></div>
      <section class="panel" role="dialog" aria-modal="true" aria-labelledby="assetDrawerTitle">
        <div class="panel-header">
          <h4 id="assetDrawerTitle" class="panel-title">Edit Asset</h4>
          <button id="btn" class="btn btn-ghost">Close</button>
        </div>

        <div class="panel-subheader">
          <div class="tabs">
            <button class="tab active" data-tab="details">Details</button>
            <button class="tab" data-tab="media">Media</button>
          </div>
        </div>

        <div class="panel-body">
          <!-- DETAILS -->
          <div id="view-details" class="view active">
            <form id="assetForm" onsubmit="return false">
              <div class="form-grid">
                <!-- Identity -->
                <div>
                  <label class="muted" for="a_assetId">Asset ID *</label>
                  <input id="a_assetId" autocomplete="off">
                </div>

                <div style="grid-column: span 2;">
                  <label class="muted" for="a_name">Name *</label>
                  <div class="field-row">
                    <button id="a_nameAutoBtn" type="button" aria-pressed="true" title="Auto-name ON (Year Make Body)" aria-label="Toggle Auto-name">
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M5 21l3-3 11-11a1 1 0 0 0-1.41-1.41L6.59 16.59 3.5 19.5A1 1 0 0 0 5 21zM15 4l2-2 2 2-2 2-2-2zm-5 2l1-1 1 1-1 1-1-1zm10 5l1-1 1 1-1 1-1-1zM8 9l1-1 1 1-1 1-1-1z"></path>
                      </svg>
                    </button>
                    <input id="a_name" class="grow" autocomplete="off" placeholder="e.g., 2018 Toyota Sedan">
                  </div>
                </div>

                <!-- Owner -->
                <div style="grid-column: span 2;">
                  <label class="muted">Owner</label>
                  <div id="ownerWrap">
                    <div id="ownerChipRow" class="chip-list"></div>
                    <div style="margin-top:8px">
                      <button id="btnAddOwner" class="btn" type="button">ADD OWNER</button>
                    </div>
                  </div>

                  <section id="ownerPicker" class="card" style="margin-top:12px;display:none">
                    <h4 style="margin:0 0 8px 0;font-size:14px;color:var(--muted)">Select Customer</h4>
                    <input id="ownerSearch" type="text" placeholder="Type to filter…">
                    <div id="ownerResults" class="list" style="margin-top:8px"></div>
                    <div class="actions" style="margin-top:10px">
                      <button id="ownerPickerClose" class="btn" type="button">Close</button>
                    </div>
                  </section>
                </div>

                <!-- Vehicle Core -->
                <div><label class="muted" for="a_year">Year</label><input id="a_year" inputmode="numeric" pattern="\\d{4}" placeholder="YYYY"></div>
                <div><label class="muted" for="a_make">Make</label><input id="a_make"></div>
                <div><label class="muted" for="a_model">Model</label><input id="a_model"></div>
                <div><label class="muted" for="a_trim">Trim/Submodel</label><input id="a_trim" placeholder="e.g., XLE, LT, Sport"></div>
                <div><label class="muted" for="a_body">Body Type</label><select id="a_body" class="input"></select></div>
                <div><label class="muted" for="a_engine">Engine Type</label><select id="a_engine" class="input"></select></div>
                <div><label class="muted" for="a_trans">Transmission</label><select id="a_trans" class="input"></select></div>
                <div><label class="muted" for="a_drivetrain">Drivetrain</label><select id="a_drivetrain" class="input"></select></div>

                <!-- Identification -->
                <div style="grid-column: span 2;">
                  <label class="muted" for="a_vin">VIN</label>
                  <div class="field-row">
                    <input id="a_vin" class="grow" autocomplete="off" placeholder="17 characters">
                    <button id="a_vinDecodeBtn" type="button" title="Decode VIN & populate fields" aria-label="Decode VIN">
                      <!-- Magic wand -->
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M3 21l9-9 3 3-9 9H3zm9.7-11.3l2.6-2.6 3 3-2.6 2.6-3-3zM14 2l2-2 2 2-2 2-2-2zm-9 5l1-1 1 1-1 1-1-1zm14 4l1-1 1 1-1 1-1-1zM8 9l1-1 1 1-1 1-1-1z"></path>
                      </svg>
                    </button>
                  </div>
                </div>
                <div><label class="muted" for="a_plate">License Plate</label><input id="a_plate" autocomplete="off"></div>
                <div><label class="muted" for="a_plateState">State/Prov</label><select id="a_plateState" class="input"></select></div>

                <!-- Condition / Appearance -->
                <div><label class="muted" for="a_color">Color</label><input id="a_color"></div>
                <div><label class="muted" for="a_fuel">Fuel Type</label><select id="a_fuel" class="input"></select></div>
                <div><label class="muted" for="a_odometer">Odometer</label><input id="a_odometer" inputmode="numeric" placeholder="miles"></div>
                <div><label class="muted" for="a_unitNo">Unit #</label><input id="a_unitNo" placeholder="Fleet/Unit #"></div>
              </div>
            </form>
          </div>

          <!-- MEDIA (unchanged) -->
          <div id="view-media" class="view" style="display:none">
            <p class="muted" style="margin-bottom:8px">Upload an image and attach supporting documents.</p>

            <section class="card" style="margin-bottom:14px">
              <h4 style="margin:0 0 8px 0;font-size:14px;color:var(--muted)">Asset Image</h4>
              <img id="ad_imgPreview" class="thumb" alt="No image">
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
                <input id="ad_imgFile" type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml,image/heic,image/heif">
                <button id="ad_uploadImg" class="btn" type="button">Upload Image</button>
                <button id="ad_removeImg" class="btn btn-danger" type="button">Remove Image</button>
              </div>
            </section>

            <section class="card">
              <h4 style="margin:0 0 8px 0;font-size:14px;color:var(--muted)">Documents</h4>
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
                <input id="ad_docFiles" type="file" multiple
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,image/*">
                <button id="ad_uploadDocs" class="btn" type="button">Upload Docs</button>
              </div>
              <div id="ad_docsList" class="doc-list"></div>
            </section>
          </div>

          <div class="actions">
            <a id="a_view" class="btn" target="_blank">View</a>
            <div style="flex:1"></div>
            <button id="a_delete" class="btn btn-danger" type="button">Delete Asset</button>
            <button id="a_save" class="btn btn-primary" type="button">Save Asset</button>
          </div>
        </div>
      </section>
    </div>`;

    // Append ALL children (style + drawer) in order
    const frag = document.createDocumentFragment();
    while (wrap.firstChild) frag.appendChild(wrap.firstChild);
    document.body.appendChild(frag);

    const drawer = $("assetDrawer");
    const scrim = drawer.querySelector(".scrim");

    $("btn").onclick = close;
    scrim.onclick = (e) => e.target === scrim && close();
    document.addEventListener("keydown", (e) => e.key === "Escape" && drawer.classList.contains("open") && close());

    // Tabs
    drawer.querySelectorAll(".tab").forEach((btn) =>
      btn.addEventListener("click", () => {
        drawer.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const name = btn.dataset.tab;
        $("view-details").style.display = name === "details" ? "block" : "none";
        $("view-media").style.display = name === "media" ? "block" : "none";
      })
    );

    // Save/Delete
    $("a_save").onclick = save;
    $("a_delete").onclick = del;

    // Media handlers (unchanged)
    $("ad_uploadImg").onclick = uploadImage;
    $("ad_removeImg").onclick = removeImage;
    $("ad_uploadDocs").onclick = uploadDocs;

    // Auto-name wand (SVG)
    $("a_nameAutoBtn").addEventListener("click", () => setAutoName(!isAutoNameOn()));
    ["a_year", "a_make", "a_body"].forEach((id) =>
      $(id).addEventListener("input", () => { if (isAutoNameOn()) maybeAutoName(); })
    );

    // VIN decode wand
    $("a_vinDecodeBtn").addEventListener("click", performVinDecode);

    // Owner picker (open/close & search)
    $("btnAddOwner").onclick = async () => {
      await refreshCustomers();
      $("ownerPicker").style.display = "block";
      renderOwnerResults("");
      $("ownerSearch").focus();
    };
    $("ownerPickerClose").onclick = () => { $("ownerPicker").style.display = "none"; };
    $("ownerSearch").addEventListener("input", (e) => renderOwnerResults(e.target.value));
  }

function fillMedia(a) {
  // Correct element IDs from the HTML
  const imgEl   = $("ad_imgPreview");
  const docsBox = $("ad_docsList");

  // ---- IMAGE ----
  // Prefer camelCase; fall back to snake_case and legacy "image"
  const rawImg = a?.imageUrl ?? a?.image_url ?? a?.image ?? "";
  const imgUrl = normalizeMediaUrl(rawImg);

  if (imgEl) {
    if (imgUrl) {
      if (imgEl.src !== imgUrl) imgEl.src = imgUrl;
      imgEl.alt = "Asset image";
      imgEl.style.display = "";
      imgEl.classList.remove("hidden");
    } else {
      imgEl.removeAttribute("src");
      imgEl.alt = "No image";
      imgEl.style.display = "none";
      imgEl.classList.add("hidden");
    }
  }

  // ---- DOCS ----
  const docs = Array.isArray(a?.docs) ? a.docs : [];
  if (docsBox) {
    docsBox.innerHTML = "";
    if (!docs.length) {
      docsBox.innerHTML = '<div class="muted" style="font-size:var(--fs-12)">No documents uploaded yet.</div>';
    } else {
      for (const d of docs) {
        const href  = normalizeMediaUrl(d.path || d.url || d.href || "");
        const label = d.label || d.name || (href ? href.split("/").pop() : "Document");
        const meta  = [d.mime || d.type || "", (typeof d.size === "number" ? (Math.round(d.size / 1024) + " KB") : "")]
                      .filter(Boolean).join(" • ");

        const row = document.createElement("div");
        row.className = "doc-item";
        row.innerHTML =
          '<div class="name">' +
            (href
              ? `<a class="mono" href="${href}" target="_blank" rel="noopener" title="${esc(label)}">${esc(label)}</a>`
              : `<span class="mono" title="${esc(label)}">${esc(label)}</span>`) +
            (meta ? `<div class="doc-meta muted" style="font-size:var(--fs-12)">${esc(meta)}</div>` : "") +
          '</div>' +
          (href ? `<a class="btn" href="${href}" download>Download</a>` : "");
        docsBox.appendChild(row);
      }
    }
  }
}


  /* ------------------ State ------------------ */
  let current = null;
  let onSavedCb = null;

  /* ------------------ Form bind ------------------ */
function setEditorData(a) {
  const incoming = { ...(a || {}) };

  // API may return `id` but not `assetId`
  if (incoming.id && !incoming.assetId) incoming.assetId = incoming.id;

  // Track originalId for safe updates/renames
  if (!incoming.originalId && (incoming.assetId || incoming.id)) {
    incoming.originalId = incoming.assetId || incoming.id;
  }

  // Merge without losing media/docs if omitted by response
  const merged = { ...(current || {}), ...incoming };
  if (!merged.imageUrl && current?.imageUrl) merged.imageUrl = current.imageUrl;
  if (!Array.isArray(merged.docs) && Array.isArray(current?.docs)) merged.docs = current.docs;

  current = merged;
  fillForm(current);
  fillMedia(current);
}



function fillForm(a) {
  $("a_assetId").value = a.assetId || a.id || "";
  $("a_name").value = a.name || "";

  $("a_year").value = a.year || "";
  $("a_make").value = a.make || "";
  $("a_model").value = a.model || "";
  $("a_trim").value = a.trim || a.submodel || "";

  populateDropdowns({
    body: a.body || "",
    engineType: a.engineType || a.engine || "",
    transmission: a.transmission || a.trans || "",
    drivetrain: a.drivetrain || "",
    fuel: a.fuel || "",
    plateState: (a.plateState || a.licenseState || "")
  });

  $("a_vin").value = (a.vin || a.serial || "").toUpperCase();
  $("a_plate").value = (a.plate || a.licensePlate || "").toUpperCase();

  $("a_color").value = a.color || "";
  $("a_fuel").value = a.fuel || "";
  $("a_odometer").value = a.odometer || a.mileage || "";
  $("a_unitNo").value = a.unitNo || a.unit || "";

  $("a_view").href = "asset.html?id=" + encodeURIComponent(a.assetId || a.id || "");
  $("assetDrawerTitle").textContent = (a.assetId || a.id) ? `Edit Asset` : "New Asset";

  // Auto-name default: ON only if blank name
  setAutoName(!a.name);

  // Owner pill(s)
  renderOwnerChips();

  // Only auto-generate ID for truly new assets (no id/assetId from API)
  if (!a.assetId && !a.id) {
    nextAssetId().then((id) => {
      if (!$("a_assetId").value) $("a_assetId").value = id;
    });
  }
}


  function maybeAutoName() {
    const y = $("a_year").value.trim();
    const m = $("a_make").value.trim();
    const b = $("a_body")?.value?.trim() || "";
    $("a_name").value = autoNameFrom(b, m, y);
  }

  /* ------------------ Owner picker ------------------ */
  function renderOwnerResults(query) {
    const box = $("ownerResults");
    const needle = String(query || "").toLowerCase().trim();
    const list = CUSTOMERS.filter((c) => {
      if (!needle) return true;
      const hay = `${displayName(c)} ${c.id || ""} ${c.customerId || ""} ${c.email || ""}`.toLowerCase();
      return hay.includes(needle);
    });

    if (!list.length) {
      box.innerHTML = `<div class="wo-muted">No customers match your search.</div>`;
      return;
    }

    box.innerHTML = list
      .map((c) => {
        const cid = c.id || c.customerId || "";
        const nm = displayName(c);
        return `
          <div class="row-line" data-row="${esc(cid)}" style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px dashed var(--hairline)">
            <div>
              <div><strong>${esc(nm)}</strong></div>
              <div class="muted">${esc(cid)}</div>
            </div>
            <div>
              <button class="btn" data-add-owner="${esc(cid)}">[+ ${esc(nm)}]</button>
            </div>
          </div>`;
      })
      .join("");

    box.querySelectorAll("button[data-add-owner]").forEach((b) => {
      b.onclick = async () => {
        const cid = b.getAttribute("data-add-owner");
        const aid = current?.assetId || $("a_assetId")?.value || "";
        if (!aid || !cid) return;

        try {
          const cust = await safeFetchJson(`${API}/customer.php?id=${encodeURIComponent(cid)}`);
          if (!cust) { toast("Link failed"); return; }
          const prev = Array.isArray(cust.linkedAssetIds) ? cust.linkedAssetIds : [];
          if (!prev.includes(aid)) {
            const ok = await postJson(`${API}/customer.php`, { ...cust, linkedAssetIds: [...prev, aid] });
            if (!ok) { toast("Link failed"); return; }
          }
        } catch { toast("Link failed"); return; }

        if (!current?.customerId) {
          const saved = await postJson(`${API}/assets.php`, { ...(current || {}), customerId: cid });
          if (saved) current = { ...current, customerId: cid };
        }
        $("ownerPicker").style.display = "none";
        await renderOwnerChips();
        toast("Owner linked");
      };
    });
  }

  /* ------------------ API ------------------ */
  async function fetchAsset(id) {
    const a = await safeFetchJson(`${API}/asset.php?id=${encodeURIComponent(id)}`);
    if (!a) throw Error("asset GET failed");
    if (a.imageUrl) a.imageUrl = relia(a.imageUrl);
    if (Array.isArray(a.docs)) a.docs.forEach((d) => (d.url = relia(d.url)));
    return a;
  }
  async function saveAssetObject(asset) {
    const res = await postJson(`${API}/assets.php`, asset);
    return res || asset;
  }

  /* ------------------ VIN Decode + Populate ------------------ */
  function dictFromResults(results) {
    const d = {};
    (Array.isArray(results) ? results : []).forEach(r => {
      const key = String(r?.Variable || "").trim();
      if (key) d[key] = r?.Value ?? null;
    });
    return d;
  }
  function normalizeDrivetrain(s) {
    s = String(s || "").toUpperCase();
    if (!s) return "";
    if (s.includes("4WD") || s.includes("4-WHEEL") || s.includes("4X4")) return "4WD";
    if (s.includes("AWD")) return "AWD";
    if (s.includes("FWD")) return "FWD";
    if (s.includes("RWD")) return "RWD";
    return s;
  }
  function normalizeFuel(s) {
    s = String(s || "").toLowerCase();
    if (!s) return "";
    if (s.includes("gasoline") || s === "gas") return "Gas";
    if (s.includes("diesel")) return "Diesel";
    if (s.includes("hybrid") && s.includes("plug")) return "Plug-in Hybrid";
    if (s.includes("hybrid")) return "Hybrid";
    if (s.includes("electric")) return "EV";
    if (s.includes("cng")) return "CNG";
    if (s.includes("lpg")) return "LPG";
    return s[0].toUpperCase() + s.slice(1);
  }
  function normalizeEngine(config, cyl) {
    const c = parseInt(cyl, 10);
    const conf = String(config || "").toLowerCase();
    if (!conf && !c) return "";
    if (conf.includes("v")) return c ? `V${c}` : "V-Engine";
    if (conf.includes("inline") || conf.includes("in-line") || conf.includes("straight")) return c ? `I${c}` : "Inline";
    if (conf.includes("electric")) return "Electric";
    if (conf.includes("hybrid")) return "Hybrid System";
    return c ? String(c) : (config || "");
  }
  function normalizeTransmission(style) {
    const s = String(style || "").toLowerCase();
    if (!s) return "";
    if (s.includes("automatic")) return "AT";
    if (s.includes("manual")) return "MT";
    if (s.includes("continuously") || s.includes("cvt")) return "CVT";
    if (s.includes("dual clutch") || s.includes("dct")) return "DCT";
    return s[0].toUpperCase() + s.slice(1);
  }

  /* ------------------ VIN Decode + Populate (REPLACE JUST THIS BLOCK) ------------------ */
  /* Helper mappers (manufacturer→make, engine/trans refinements) */
  function rp_chooseMakeFrom(d) {
    const direct = String(d.Make || "").trim();
    if (direct) return direct;

    const manu = String(d.Manufacturer || d.ManufacturerName || "").trim();
    if (!manu) return "";

    const KNOWN = [
      "Acura", "Alfa Romeo", "Audi", "BMW", "Buick", "Cadillac", "Chevrolet", "Chrysler", "Dodge", "Ferrari", "Fiat",
      "Ford", "GMC", "Genesis", "Honda", "Hyundai", "Infiniti", "Jaguar", "Jeep", "Kia", "Lamborghini", "Land Rover",
      "Lexus", "Lincoln", "Maserati", "Mazda", "Mercedes-Benz", "MINI", "Mitsubishi", "Nissan", "Porsche", "Ram",
      "Subaru", "Tesla", "Toyota", "Volkswagen", "Volvo", "Bentley", "Rolls-Royce", "Bugatti", "Rivian", "Lucid", "Polestar"
    ];
    const low = manu.toLowerCase();
    for (const k of KNOWN) {
      if (low.includes(k.toLowerCase().replace("-", " "))) return k;
    }
    const first = manu.split(/[,\s]/)[0] || "";
    return first ? first[0].toUpperCase() + first.slice(1).toLowerCase() : "";
  }
  function rp_refineTransmission(style, speeds) {
    const t = normalizeTransmission(style);
    const g = parseInt(speeds, 10);
    if (t === "AT" && g === 1) return "1AT"; // single-speed automatic (e.g., many EVs)
    if (t === "MT" && g === 1) return "1MT";
    return t;
  }
  function rp_engineFromVPIC(d) {
    const cfg = d.EngineConfiguration || d["Engine Configuration"];
    const cyl = d.EngineNumberofCylinders || d["Engine Number of Cylinders"];
    const turbo = (d.EngineTurbo || d.Turbo || "").toString().toLowerCase() === "yes";

    // Start with the existing normalizer
    let e = normalizeEngine(cfg, cyl);

    // Recognize boxer/flat layouts
    const conf = String(cfg || "").toLowerCase();
    const c = parseInt(cyl, 10);
    if (!e && /electric/.test(conf)) e = "Electric";
    if ((/horiz|flat|boxer/.test(conf)) && c) e = `H${c}`;
    if (turbo && /^([IVH]\d)/i.test(e)) e = `${e} Turbo`;

    return e;
  }

  async function performVinDecode() {
    const btn = $("a_vinDecodeBtn");
    const vinInput = $("a_vin");
    let vin = (vinInput.value || "").trim().toUpperCase();

    if (!vin || vin.length !== 17) {
      toast("Enter a 17-character VIN");
      vinInput.focus();
      return;
    }

    try {
      btn.disabled = true;

      // ⬇️ Switch to the extended endpoint
      const url = `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValuesExtended/${encodeURIComponent(vin)}?format=json`;
      const data = await safeFetchJson(url);
      if (!data || !Array.isArray(data.Results) || !data.Results.length) {
        toast("VIN decode failed");
        return;
      }

      // Extended endpoint returns an object with named fields;
      // gracefully fallback if an older array-of-Variable/Value ever appears.
      const first = data.Results[0] || {};
      const d = (first && typeof first === "object" && !("Variable" in first))
        ? first
        : dictFromResults(data.Results);

      const errCode = String(d.ErrorCode || d["Error Code"] || "").trim();
      const errText = String(d.ErrorText || d["Error Text"] || "").trim();

      // ---- Map fields → current data model (preserved) ----
      const year = String(d.ModelYear || d["Model Year"] || "").trim();
      const make = rp_chooseMakeFrom(d); // Manufacturer → Make (schema-preserving)
      const model = String(d.Model || "").trim();
      const trim = String(d.NCSAModel || d.Trim || d.Series || d.Series2 || "").trim();

      const bodyClass = String(d.BodyClass || d["Body Class"] || "").trim();
      const body = bodyClass; // (kept as free-text; your dropdown ensures/ensuresOption)

      const driveType = normalizeDrivetrain(d.DriveType || d["Drive Type"]);
      const fuelType = normalizeFuel(d.FuelTypePrimary || d["Fuel Type - Primary"]);
      const engineType = rp_engineFromVPIC(d);

      const transStyle = d.TransmissionStyle || d["Transmission Style"];
      const transSpeeds = d.TransmissionSpeeds || d["Transmission Speeds"] || d.NumberofGears || d["Number of Gears"];
      const transmission = rp_refineTransmission(transStyle, transSpeeds);

      // ---- Apply to UI (ensuring options exist) ----
      if (year) $("a_year").value = year;
      if (make) $("a_make").value = make;
      if (model) $("a_model").value = model;
      if (trim) $("a_trim").value = trim;

      function setSelect(id, val) {
        if (!val) return;
        const sel = $(id);
        if (!sel) return;
        ensureOption(sel, val);
        sel.value = val;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
      setSelect("a_body", body);
      setSelect("a_drivetrain", driveType);
      setSelect("a_fuel", fuelType);
      setSelect("a_engine", engineType);
      setSelect("a_trans", transmission);

      $("a_vin").value = vin;            // keep uppercase VIN
      if (isAutoNameOn()) maybeAutoName(); // Year Make Body

      if (errCode && errCode !== "0") {
        console.warn("[VIN] VPIC warnings:", errCode, errText);
        toast("Decoded with warnings");
      } else {
        toast("VIN decoded");
      }
    } catch (e) {
      console.error(e);
      toast("Decode failed");
    } finally {
      btn.disabled = false;
    }
  }

  /* ------------------ Open / Close ------------------ */
  function open(asset = null, opt = {}) {
    mount();
    onSavedCb = typeof opt.onSaved === "function" ? opt.onSaved : null;
    setEditorData(asset || {});
    const d = $("assetDrawer");
    d.classList.add("open");
    d.setAttribute("aria-hidden", "false");
    document.body.classList.add("rp-modal-lock");
  }
  async function openById(id, opt = {}) {
    mount();
    onSavedCb = typeof opt.onSaved === "function" ? opt.onSaved : null;
    let a;
    try { a = await fetchAsset(id); } catch { a = { assetId: id }; }
    setEditorData(a);
    const d = $("assetDrawer");
    d.classList.add("open");
    d.setAttribute("aria-hidden", "false");
    document.body.classList.add("rp-modal-lock");
  }
  function close() {
    const d = $("assetDrawer");
    d.classList.remove("open");
    d.setAttribute("aria-hidden", "true");
    document.body.classList.remove("rp-modal-lock");
  }

  /* ------------------ Save/Delete ------------------ */
async function save() {
  const s = {
    assetId: $("a_assetId").value.trim(),
    name: $("a_name").value.trim(),

    year: $("a_year").value.trim(),
    make: $("a_make").value.trim(),
    model: $("a_model").value.trim(),
    trim: $("a_trim").value.trim(),
    body: $("a_body").value.trim(),
    engineType: $("a_engine").value.trim(),
    transmission: $("a_trans").value.trim(),
    drivetrain: $("a_drivetrain").value.trim(),

    vin: $("a_vin").value.trim().toUpperCase(),
    plate: $("a_plate").value.trim().toUpperCase(),
    plateState: $("a_plateState").value.trim().toUpperCase(),

    color: $("a_color").value.trim(),
    fuel: $("a_fuel").value.trim(),
    odometer: $("a_odometer").value.trim(),
    unitNo: $("a_unitNo").value.trim(),

    customerId: current?.customerId ?? null,

    imageUrl: current?.imageUrl,
    docs: Array.isArray(current?.docs) ? current.docs : [],

    // NEW: carry the originally loaded id so server updates instead of duplicating
    originalId: current?.originalId || current?.assetId || undefined,
  };

  if (isAutoNameOn() && !s.name) s.name = autoNameFrom(s.body, s.make, s.year);
  if (!s.assetId || !s.name) { toast("Asset ID and Name required"); return; }
  if (s.vin && s.vin.length !== 17) toast("VIN should be 17 characters");

  try {
    const saved = await saveAssetObject(s);
    const id = saved.assetId || s.assetId;
    let fresh; try { fresh = await fetchAsset(id); } catch { }
    const merged = { ...(fresh || {}), ...(saved || {}), ...s, assetId: id };

    // Ensure originalId tracks the canonical id after first save/rename
    if (!merged.originalId) merged.originalId = id;

    setEditorData(merged);
    toast("Asset saved");
    onSavedCb && onSavedCb(merged);
  } catch (e) {
    console.error(e);
    toast("Save failed");
  }
}


  async function del() {
    const id = $("a_assetId").value.trim() || current?.assetId;
    if (!id) return toast("No asset selected");
    if (!confirm("Delete this asset? This cannot be undone.")) return;
    try {
      const token = await getCsrf();
      const r = await fetch(noStore(`${API}/asset.php?id=${encodeURIComponent(id)}`), {
        method: "DELETE",
        headers: { "X-CSRF": token },
        credentials: "same-origin"
      });
      if (!r.ok) throw new Error(String(r.status));
      toast("Asset deleted");
      close();
    } catch (e) {
      console.error(e);
      toast("Delete failed");
    }
  }


async function uploadImage() {
  const id = $("a_assetId").value.trim() || current?.assetId;
  const file = $("ad_imgFile").files[0];
  if (!id) return toast("Set Asset ID first");
  if (!file) return toast("Choose an image");

  try {
    const csrf = await getCsrf();

    const fd = new FormData();
    fd.append("scope", "asset-image");
    fd.append("assetId", id);
    fd.append("file", file);
    fd.append("csrf", csrf);

    const r = await fetch(noStore(`${API}/upload.php`), {
      method: "POST",
      body: fd,
      credentials: "same-origin",
      headers: { "X-CSRF": csrf, "Accept": "application/json" }
    });
    if (!r.ok) throw Error("upload " + r.status);
    const { url } = await r.json();
    const imageUrl = "/" + String(url).replace(/^\/+/, "");

    // Media-only update to avoid touching unrelated columns
    const save = await postJson(`${API}/assets.php`, {
      action: "media",
      id,
      assetId: id,
      imageUrl
    });

    // Keep the UI sticky even if server omits the field
    setEditorData({ ...(save || {}), id, assetId: id, imageUrl });
    toast("Image uploaded");
  } catch (e) {
    console.error(e);
    toast("Upload failed");
  }
}

async function uploadDocs() {
  const id = $("a_assetId").value.trim() || current?.assetId;
  const files = Array.from($("ad_docFiles").files || []);
  if (!id) return toast("Set Asset ID first");
  if (!files.length) return toast("Choose at least one document");

  try {
    const csrf = await getCsrf();
    const appended = [];

    for (const f of files) {
      const fd = new FormData();
      fd.append("scope", "asset-doc");
      fd.append("assetId", id);
      fd.append("file", f);
      fd.append("csrf", csrf);

      const r = await fetch(noStore(`${API}/upload.php`), {
        method: "POST",
        body: fd,
        credentials: "same-origin",
        headers: { "X-CSRF": csrf, "Accept": "application/json" }
      });
      if (!r.ok) throw Error("upload " + r.status);
      const { url } = await r.json();

      appended.push({
        path: "/" + String(url).replace(/^\/+/, ""),
        label: f.name,
        mime: f.type,
        size: f.size
      });
    }

    // Media-only update (append docs). Backend will ignore if docs table isn't present.
    const save = await postJson(`${API}/assets.php`, {
      action: "media",
      id,
      assetId: id,
      appendDocs: appended
    });

    // Locally append so UI never blanks out
    const merged = {
      ...(save || {}),
      id, assetId: id,
      docs: [...(current?.docs || []), ...appended]
    };

    $("ad_docFiles").value = "";
    setEditorData(merged);
    toast("Documents uploaded");
  } catch (e) {
    console.error(e);
    toast("Docs upload failed");
  }
}


async function removeImage() {
  const id = $("a_assetId").value.trim() || current?.assetId;
  if (!id) return toast("No asset selected");
  try {
    const a = { ...(current || {}), assetId: id, imageUrl: null, _deleteImage: true };
    const saved = await saveAssetObject(a);
    let fresh; try { fresh = await fetchAsset(id); } catch {}
    const merged = { ...(fresh || {}), ...(saved || {}), ...a };
    setEditorData(merged);

    // ensure preview hides right away
    const imgEl = $("ad_imgPreview");
    if (imgEl) { imgEl.removeAttribute("src"); imgEl.alt = "No image"; imgEl.style.display = "none"; imgEl.classList.add("hidden"); }

    toast("Image removed");
  } catch (e) {
    console.error(e);
    toast("Remove failed");
  }
}

async function uploadDocs() {
  const id = $("a_assetId").value.trim() || current?.assetId;
  if (!id) return toast("Set Asset ID first");

  const files = Array.from($("ad_docFiles").files || []);
  if (!files.length) return toast("Choose at least one document");

  let existing;
  try { existing = await fetchAsset(id); } catch { toast("Asset not found — save the asset first"); return; }

  try {
    const csrf = await getCsrf(); // <-- NEW

    const name = $("a_name").value.trim() || existing.name || id;
    const a = { ...(existing || {}), assetId: id, docs: Array.isArray(existing?.docs) ? [...existing.docs] : [] };

    for (const f of files) {
      const fd = new FormData();
      fd.append("scope", "asset-doc");
      fd.append("assetId", id);
      fd.append("assetName", name);
      fd.append("file", f);
      fd.append("csrf", csrf); // <-- NEW

      const r = await fetch(noStore(`${API}/upload.php`), {
        method: "POST",
        body: fd,
        credentials: "same-origin",                 // <-- NEW
        headers: { "X-CSRF": csrf, "Accept": "application/json" } // <-- NEW
      });
      if (!r.ok) throw Error("upload " + r.status);
      const { url } = await r.json();

      a.docs.push({
        name: f.name,
        url: "/" + String(url).replace(/^\/+/, ""),
        type: f.type,
        size: f.size,
        uploadedAt: new Date().toISOString()
      });
    }

    const saved = await saveAssetObject(a);
    $("ad_docFiles").value = "";

    let fresh; try { fresh = await fetchAsset(id); } catch {}
    setEditorData({ ...(fresh || {}), ...(saved || {}), ...a });
    toast("Documents uploaded");
  } catch (e) {
    console.error(e);
    toast("Docs upload failed");
  }
}


  async function removeDoc(assetId, url) {
    if (!assetId || !url) return;
    try {
      const a = await fetchAsset(assetId);
      a.docs = (a.docs || []).filter((d) => relia(d.url) !== relia(url));
      const saved = await saveAssetObject(a);
      let fresh; try { fresh = await fetchAsset(assetId); } catch { }
      setEditorData({ ...(fresh || {}), ...(saved || {}), ...a });
      toast("Document removed");
    } catch (e) {
      console.error(e);
      toast("Delete failed");
    }
  }

  /* ------------------ Expose ------------------ */
  window.AssetDrawer = { open, openById, close };
})();
