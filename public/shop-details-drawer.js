/* =====================================================================
   ReliaPro — Shop Details Drawer
   Dependencies: styles.css tokens, /api/shop.php, /api/shop-logo.php
   Exposes: window.ShopDetails.open(), .close()
   Last Revised: 2025-11-11
   ===================================================================== */
;(function () {
  const API_BASE = (window.API || "/api");
  const STORE_KEY = "relia.shop.details.cache.v1";

  // --- robust CSRF getter (awaits guard, then falls back to session) ---
  async function getCSRF(){
    if (window.Auth?.csrf) return window.Auth.csrf;
    await new Promise((resolve)=>{
      if (window.Auth?.csrf) return resolve();
      let done = false;
      const on = () => { done = true; window.removeEventListener('auth:ready', on); resolve(); };
      window.addEventListener('auth:ready', on, { once:true });
      setTimeout(()=>{ if (!done) resolve(); }, 800);
    });
    if (window.Auth?.csrf) return window.Auth.csrf;
    try{
      const r = await fetch('/api/auth.php?action=session', { credentials:'same-origin', cache:'no-store' });
      if (r.ok){
        const j = await r.json();
        return j?.csrf || j?.user?.csrf || null;
      }
    }catch{}
    return null;
  }

  /* ---- tiny DOM helper ---- */
  function h(tag, attrs = {}, children = []) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "class") el.className = v;
      else if (k === "style") {
        if (typeof v === "string") el.style.cssText = v;
        else if (v && typeof v === "object") Object.assign(el.style, v);
      } else if (k.startsWith("on") && typeof v === "function") {
        el.addEventListener(k.slice(2), v);
      } else if (v !== null && v !== undefined) {
        el.setAttribute(k, v);
      }
    }
    (Array.isArray(children) ? children : [children]).forEach(c => {
      if (c == null) return;
      el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return el;
  }

  /* ---- styles ---- */
  const css = `
  .drawer-overlay{position:fixed;inset:0;background:rgba(0,0,0,0.5);opacity:0;pointer-events:none;transition:opacity .18s ease;z-index:10010}
  .drawer-overlay.is-open{opacity:1;pointer-events:auto}
  .drawer-panel{position:fixed;top:0;right:0;height:100dvh;width:min(720px,100%);background:var(--panel,#0b1220);border-left:1px solid var(--border);box-shadow:-8px 0 24px rgba(0,0,0,0.35);transform:translateX(100%);transition:transform .18s ease;display:flex;flex-direction:column;z-index:10020}
  .drawer-panel.is-open{transform:translateX(0)}
  .drawer-header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px;border-bottom:1px solid var(--border)}
  .drawer-title{margin:0;font-size:var(--fs-18,18px)}
  .drawer-body{padding:14px;overflow:auto;display:grid;gap:14px}
  .drawer-footer{display:flex;justify-content:space-between;gap:10px;align-items:center;padding:12px 14px;border-top:1px solid var(--border);background:var(--panel-2,#0c1424)}
  .form-grid{display:grid;grid-template-columns:1fr;gap:12px}
  @media (min-width:900px){ .form-grid.cols-2{grid-template-columns:1fr 1fr} }
  label .hint{color:var(--muted);font-size:var(--fs-12,12px)}
  input[type="text"],input[type="email"],input[type="tel"],input[type="url"],input[type="number"],textarea,select{width:100%}
  .row{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  .hours{display:grid;grid-template-columns:1.2fr .9fr .9fr;gap:8px;align-items:center}
  .hours .day{font-weight:600}
  .switch {display:inline-flex;gap:8px;align-items:center}
  .switch input{transform:translateY(1px)}
  .logo-box{display:flex;gap:12px;align-items:center}
  .logo-box img{width:56px;height:56px;object-fit:contain;background:#fff;border-radius:8px;border:1px solid var(--border)}
  .status{color:var(--muted);font-size:var(--fs-12,12px)}
  .danger{color:#ef4444}
  .success{color:#22c55e}
  `;

  let overlay, panel, form, btnSave, btnClose, btnDeleteLogo, statusEl, dirty = false, current = null, busy = false;

  function injectCSSOnce() {
    if (document.getElementById("shop-details-css")) return;
    document.head.appendChild(h("style", { id:"shop-details-css" }, css));
  }

  function ensureDOM() {
    if (overlay) return;
    injectCSSOnce();

    overlay = h("div", { class:"drawer-overlay", "aria-hidden":"true" });
    panel   = h("aside", { class:"drawer-panel", role:"dialog", "aria-modal":"true", "aria-labelledby":"shop-drawer-title" });

    const header = h("div", { class:"drawer-header" }, [
      h("h2", { id:"shop-drawer-title", class:"drawer-title" }, "Shop Details"),
      h("div", {}, [ h("button", { class:"btn btn-ghost", id:"shop-close" }, "Close") ])
    ]);

    form = h("form", { class:"drawer-body", id:"shop-form" });

    form.append(
      section("Identity", [
        grid2([
          field("Shop Name",     { name:"name", required:true, placeholder:"ReliaPro Demo Shop" }),
          field("Legal Name",    { name:"legalName", placeholder:"ReliaPro, LLC" }),
          field("Phone",         { name:"phone", type:"tel",   placeholder:"(555) 123-4567" }),
          field("Support Email", { name:"email", type:"email", placeholder:"service@example.com" }),
          field("Website",       { name:"website", type:"url", placeholder:"https://example.com" }),
          field("Tax ID (EIN)",  { name:"taxId", placeholder:"00-0000000" }),
          field("Shop Registration Number", { name:"registrationNumber", placeholder:"e.g., State/Local registration" })
        ]),
        h("div", { class:"logo-box" }, [
          h("img", { id:"shop-logo", alt:"Logo preview", src:"", style:{display:"none"} }),
          h("div", {}, [
            h("label", {}, ["Logo", h("div", { class:"hint" }, "PNG/JPG; square works best")]),
            h("div", { style:{display:"flex",gap:"8px"} }, [
              h("input", { type:"file", accept:"image/*", id:"shop-logo-input" }),
              (btnDeleteLogo = h("button", { type:"button", class:"btn btn-ghost", id:"shop-del-logo", style:{display:"none"} }, "Remove"))
            ])
          ])
        ])
      ]),
      section("Address", [
        grid2([
          field("Address Line 1", { name:"addr1", required:true, placeholder:"123 Main St" }),
          field("Address Line 2", { name:"addr2", placeholder:"Suite 100" }),
          field("City",           { name:"city",  required:true }),
          field("State/Province", { name:"state", required:true }),
          field("Postal Code",    { name:"zip",   required:true }),
          field("Country",        { name:"country", required:true, value:"USA" })
        ]),
        grid2([
          field("Time Zone",         { name:"tz",       placeholder:"America/New_York", value: Intl.DateTimeFormat().resolvedOptions().timeZone }),
          field("Default Tax Rate %",{ name:"taxRate",  type:"number", step:"0.01", min:"0", placeholder:"8.25" })
        ])
      ]),
      section("Business Hours", [ hoursTable() ]),
      section("Rates & Terms", [
        grid2([
          field("Default Labor Rate (per hour)", { name:"laborRate", type:"number", step:"0.01", min:"0", placeholder:"120" }),
          toggleGroup("Payment Methods", [
            ["payCard","Cards"], ["payCash","Cash"], ["payACH","ACH/Bank"], ["payFin","Financing"]
          ])
        ])
        // (Removed) Invoice Footer / Terms — now managed in Agreements
      ])
    );

    const footer = h("div", { class:"drawer-footer" }, [
      (statusEl = h("div", { class:"status", id:"shop-status" }, "—")),
      h("div", { style:{display:"flex",gap:"8px"} }, [
        (btnClose = h("button", { type:"button", class:"btn btn-ghost", id:"shop-cancel" }, "Cancel")),
        (btnSave  = h("button", { type:"submit", class:"btn", id:"shop-save", form:"shop-form" }, "Save"))
      ])
    ]);

    panel.append(header, form, footer);
    document.body.append(overlay, panel);

    // --- wiring ---
    overlay.addEventListener("click", tryClose);
    panel.querySelector("#shop-close").addEventListener("click", tryClose);
    btnClose.addEventListener("click", tryClose);
    form.addEventListener("submit", onSubmit);
    form.addEventListener("input", () => setDirty(true));
    document.addEventListener("keydown", (e)=> {
      if (panel.classList.contains("is-open") && e.key === "Escape") tryClose();
    });
    panel.querySelector("#shop-logo-input").addEventListener("change", onLogoChange);
    btnDeleteLogo.addEventListener("click", onLogoDelete);

    btnSave.addEventListener("click", (e) => {
      if (form && typeof form.requestSubmit === "function") {
        e?.preventDefault();
        form.requestSubmit();
      }
    });
  }

  function section(title, children){
    return h("section", { class:"card" }, [
      h("h3", { style:"margin:0 0 8px 0;font-size:var(--fs-16);color:var(--muted)" }, title),
      h("div", {}, children)
    ]);
  }
  function grid2(children){ return h("div", { class:"form-grid cols-2" }, children); }
  function field(labelText, opts){
    const { as, name, type="text", required, placeholder, value, rows=2 } = (opts||{});
    const control = as==="textarea"
      ? h("textarea", { name, rows, placeholder, ...(value!=null?{value}:{}), required: required||undefined })
      : h("input", { type, name, placeholder, ...(value!=null?{value}:{}), required: required||undefined });
    return h("label", {}, [ h("div", {}, labelText), control ]);
  }
  function toggleGroup(label, items){
    const wrap = h("div", {}); wrap.append(h("div", {}, label));
    const row = h("div", { style:{display:"flex",gap:"16px",flexWrap:"wrap"} });
    items.forEach(([name, text])=>{
      const id = "ch-"+name;
      const chk = h("input", { type:"checkbox", id, name });
      row.append(h("label", { class:"switch", for:id }, [ chk, text ]));
    });
    wrap.append(row);
    return wrap;
  }
  function hoursTable(){
    const days = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
    const wrap = h("div", { class:"card" }, [
      h("div", { class:"hours", style:"font-size:var(--fs-12);color:var(--muted);margin-bottom:6px" }, [
        h("div", {}, "Day"), h("div", {}, "Open"), h("div", {}, "Close")
      ])
    ]);
    days.forEach(d=>{
      const row = h("div", { class:"hours" }, [
        h("div", { class:"day" }, d),
        h("input", { type:"time", name:`hours.${d}.open` }),
        h("input", { type:"time", name:`hours.${d}.close` })
      ]);
      wrap.append(row);
    });
    const hint = h("div", { class:"hint", style:"margin-top:6px" }, "Leave times empty to mark the day as closed.");
    return h("div", {}, [wrap, hint]);
  }

  function $(sel, root=document){ return root.querySelector(sel); }
  function $all(sel, root=document){ return Array.from(root.querySelectorAll(sel)); }

  function setBusy(v){
    busy = v;
    panel?.classList.toggle("is-busy", !!v);
    $all("input,select,textarea,button", panel || document).forEach(el=> el.disabled = !!v && el.id!=="shop-cancel");
    if (statusEl) statusEl.textContent = v ? "Saving…" : (dirty ? "Unsaved changes" : "—");
  }
  function setDirty(v){
    dirty = !!v;
    if (statusEl) statusEl.textContent = v ? "Unsaved changes" : "—";
  }

  // --- GET helper ---
  async function fetchJSON(url, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    const csrf = await getCSRF();
    if (csrf) headers['X-CSRF'] = csrf;
    const r = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      ...opts
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }

  // --- POST helper ---
  async function sendJSON(url, bodyObj, opts = {}) {
    const csrf = await getCSRF();
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    if (csrf) headers['X-CSRF'] = csrf;
    const r = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      body: JSON.stringify(bodyObj || {})
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }

  function readForm(){
    const fd = new FormData(form);
    const obj = {};
    for (const [k,v] of fd.entries()){
      if (k.startsWith("hours.")){
        const [, day, part] = k.split(".");
        obj.hours ||= {};
        obj.hours[day] ||= {};
        obj.hours[day][part] = v || null;
      } else if (k.startsWith("pay")){
        obj.payments ||= {};
        obj.payments[k] = true;
      } else {
        obj[k] = v;
      }
    }
    obj.payments = {
      payCard: !!fd.get("payCard"),
      payCash: !!fd.get("payCash"),
      payACH:  !!fd.get("payACH"),
      payFin:  !!fd.get("payFin")
    };
    obj.taxRate   = Number(obj.taxRate||0);
    obj.laborRate = Number(obj.laborRate||0);
    return obj;
  }

  function fillForm(data){
    current = data || {};
    const set = (name, val) => {
      const el = form.querySelector(`[name="${name}"]`);
      if (el) el.value = val ?? "";
    };
    set("name", data.name);
    set("legalName", data.legalName);
    set("phone", data.phone);
    set("email", data.email);
    set("website", data.website);
    set("taxId", data.taxId);
    set("registrationNumber", data.registrationNumber ?? "");
    set("addr1", data.addr1);
    set("addr2", data.addr2);
    set("city", data.city);
    set("state", data.state);
    set("zip", data.zip);
    set("country", data.country);
    set("tz", data.tz);
    set("taxRate", data.taxRate);
    set("laborRate", data.laborRate);
    // (Removed) set("invoiceFooter", data.invoiceFooter);

    const hours = data.hours || {};
    for (const d of ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"]){
      set(`hours.${d}.open`,  hours[d]?.open  || "");
      set(`hours.${d}.close`, hours[d]?.close || "");
    }

    form.querySelector('[name="payCard"]').checked = !!data?.payments?.payCard;
    form.querySelector('[name="payCash"]').checked = !!data?.payments?.payCash;
    form.querySelector('[name="payACH"]').checked  = !!data?.payments?.payACH;
    form.querySelector('[name="payFin"]').checked  = !!data?.payments?.payFin;
  }

  function loadFromLocal(){
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch { return null; }
  }
  function saveToLocal(data){
    try { localStorage.setItem(STORE_KEY, JSON.stringify(data)); } catch {}
  }
  function clearLocal(){ try{ localStorage.removeItem(STORE_KEY); }catch{} }

  function emitUpdated(detail){
    try { window.dispatchEvent(new CustomEvent("shop:updated", { detail })); } catch {}
  }

  async function load(){
    setBusy(true);
    try {
      const data = await fetchJSON(`${API_BASE}/shop.php`);
      fillForm(data);
      if (statusEl) statusEl.textContent = "Loaded from server";
      emitUpdated(data);
    } catch {
      const cached = loadFromLocal();
      if (cached) {
        fillForm(cached);
        if (statusEl) statusEl.textContent = "Loaded from device (offline cache)";
        emitUpdated(cached);
      } else {
        const seed = {
          name:"ReliaPro Demo Shop", legalName:"ReliaPro, LLC",
          phone:"(555) 123-4567", email:"service@example.com", website:"https://example.com",
          taxId:"", registrationNumber:"",
          addr1:"123 Main St", city:"Anytown", state:"ST", zip:"00000", country:"USA",
          tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
          taxRate:8.0, laborRate:120.00,
          payments:{ payCard:true, payCash:true, payACH:false, payFin:false },
          hours:{
            Mon:{open:"08:30", close:"17:30"}, Tue:{open:"08:30", close:"17:30"},
            Wed:{open:"08:30", close:"17:30"}, Thu:{open:"08:30", close:"17:30"},
            Fri:{open:"08:30", close:"17:30"}, Sat:{open:"09:00", close:"13:00"}, Sun:{}
          }
          // invoiceFooter intentionally omitted (managed under Agreements)
        };
        fillForm(seed);
        if (statusEl) statusEl.textContent = "Sample data (API not available)";
        emitUpdated(seed);
      }
    } finally {
      setBusy(false);
    }
  }

  async function onSubmit(e){
    e.preventDefault();
    const payload = readForm();
    setBusy(true);
    try{
      const saved = await sendJSON(`${API_BASE}/shop.php`, payload);
      const final = (saved && Object.keys(saved).length) ? saved : payload;
      fillForm(final);
      clearLocal();
      if (statusEl) {
        statusEl.textContent = "Saved ✓";
        statusEl.classList.remove("danger"); statusEl.classList.add("success");
        setTimeout(()=> { if (statusEl) statusEl.textContent="—"; }, 1200);
      }
      setDirty(false);
      emitUpdated(final);
    }catch{
      saveToLocal(payload);
      if (statusEl) {
        statusEl.textContent = "Saved locally (offline/500) — will retry later";
        statusEl.classList.remove("success"); statusEl.classList.add("danger");
      }
      emitUpdated(payload);
    }finally{
      setBusy(false);
    }
  }

  async function onLogoChange(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const img = document.querySelector("#shop-logo");
    img.src = URL.createObjectURL(file);
    img.style.display = "";
    document.querySelector("#shop-del-logo").style.display = "";

    const fd = new FormData();
    fd.append("file", file);

    try {
      const csrf = await getCSRF();
      const r = await fetch(`${API_BASE}/shop-logo.php`, {
        method: "POST",
        body: fd,
        credentials: "same-origin",
        headers: csrf ? { "X-CSRF": csrf } : {}
      });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const { url } = await r.json().catch(()=>({}));
      if (url) img.src = url;
      current = current || {};
      if (url) current.logoUrl = url;
      setDirty(true);
      if (statusEl) statusEl.textContent = "Logo uploaded ✓";
      emitUpdated(current);
    }catch{
      if (statusEl) statusEl.textContent = "Logo set locally (upload failed)";
      setDirty(true);
      current = current || {};
      emitUpdated(current);
    }
  }

  function onLogoDelete(){
    const img = document.querySelector("#shop-logo");
    img.removeAttribute("src"); img.style.display = "none";
    document.querySelector("#shop-del-logo").style.display = "none";
    current = current || {};
    delete current.logoUrl;
    setDirty(true);
    emitUpdated(current);
  }

  function tryClose(){ if (!busy) close(); }
  function open(){ ensureDOM(); overlay.classList.add("is-open"); panel.classList.add("is-open"); load(); }
  function openById(){ open(); }
  function close(){ overlay.classList.remove("is-open"); panel.classList.remove("is-open"); }

  window.ShopDetails = { open, openById, close };
})();
