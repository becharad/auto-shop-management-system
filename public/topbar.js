/* ============================================================
 * ReliaPro Topbar — unified header + centered Shop Tag + user pill + user menu
 * File: /public/topbar.js
 * Author: GPT-5 Thinking
 * Last Revised: 2025-11-10
 *
 * Stable with auth_guard.js:
 *  - Waits for window.Auth / 'auth:ready' before hitting session
 *  - Uses credentials:'same-origin' everywhere
 *  - Never redirects on 401 (let the guard decide)
 *  - Works with your light/dark tokens (uses --text instead of --fg)
 * ============================================================ */
(function () {
  if (window.ReliaTopbar) return; // singleton guard

  const rootEl = document.documentElement;
  const $$ = (s, root = document) => Array.from(root.querySelectorAll(s));
  const $ = (s, root = document) => root.querySelector(s);

  // ---------- THEME ----------
  const LS_THEME = "rp_theme";
  const validTheme = (t) => t === "light" || t === "dark";
  function getInitialTheme() {
    const saved = localStorage.getItem(LS_THEME);
    if (validTheme(saved)) return saved;
    try {
      return (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches)
        ? "light" : "dark";
    } catch (e) { return "dark"; }
  }
  function applyTheme(theme) {
    rootEl.setAttribute("data-theme", theme);
    localStorage.setItem(LS_THEME, theme);
  }
  function setTheme(theme) { if (validTheme(theme)) applyTheme(theme); }
  applyTheme(getInitialTheme());

  // ---------- OPTIONAL CSS INJECTION ----------
  (function injectCSS() {
    if ($("#rpTopbarShopStyles")) return;
    const css = `
/* Centered Shop Tag */
.tb-center{ display:flex; align-items:center; justify-content:center; }
.tb-shoptag{
  display:inline-flex; align-items:center; gap:8px;
  max-width:min(70vw, 780px); padding:8px 12px;
  border:1px solid var(--border); background:var(--panel-2);
  color:var(--text); border-radius:999px; cursor:pointer; overflow:hidden;
}
.tb-shoptag .dot{ width:10px; height:10px; border-radius:999px; box-shadow:0 0 0 1px var(--border) inset; background:#d14343; }
.tb-shoptag.open .dot{ background:#10b981; }
.tb-shoptag .name{ font-weight:800; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }

/* Read-only dropdown below the top bar */
.rp-shopdrop{ position:fixed; left:0; right:0; top:56px; z-index:1200; display:none; padding:8px; }
.rp-shopdrop.open{ display:block; }
.rp-shopdrop .inner{
  margin:0 auto; max-width:960px; background:var(--panel); border:1px solid var(--border);
  border-radius:14px; box-shadow:0 10px 30px rgba(0,0,0,.35); padding:12px;
}
.shop-head{ display:flex; align-items:center; justify-content:space-between; gap:10px; }
.shop-title{ font-size:18px; font-weight:800; line-height:1.2; margin:0; }
.status-chip{ display:inline-flex; align-items:center; gap:6px; border:1px solid var(--border); border-radius:999px; padding:4px 8px; font-size:12px; }
.status-dot{ width:8px; height:8px; border-radius:999px; background:#d14343; }
.status-chip.open .status-dot{ background:#10b981; }
.shop-grid{ display:grid; grid-template-columns:1fr; gap:10px; margin-top:10px; }
.kv{ display:flex; gap:8px; align-items:baseline; }
.kv label{ min-width:84px; color:var(--muted); font-size:12px; }
@media (min-width: 800px){
  .shop-title{ font-size:20px; }
  .rp-shopdrop .inner{ padding:14px 16px; }
  .shop-grid{ grid-template-columns:1fr 1fr; }
}

/* --- Scrim (for drawers) --- */
.rp-scrim{ position:fixed; inset:0; background:rgba(0,0,0,.35); display:none; z-index:1000; }
.rp-scrim.open{ display:block; }

/* --- User pill (avatar + username only; dropdown lives separately) --- */
.tb-right{ display:flex; align-items:center; gap:10px; }
.tb-userpill{
  display:none; align-items:center; gap:8px; max-width:42vw;
  background:var(--panel); border:1px solid var(--border);
  color:var(--text); border-radius:999px; padding:6px 10px;
  box-shadow:var(--shadow, 0 2px 8px rgba(0,0,0,.06));
  font: 600 12px/1 system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
}
.tb-userpill.show{ display:inline-flex; }
.tb-userpill .up-text{ white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.tb-userpill .up-avatar{ width:16px; height:16px; display:inline-flex; align-items:center; justify-content:center; }
.tb-userpill[aria-expanded="true"]{ outline:2px solid var(--accent, #2563eb); outline-offset:2px; }

/* --- User Menu (anchored dropdown) --- */
.rp-usermenu{ position:fixed; z-index:1300; display:none; }
.rp-usermenu.open{ display:block; }
.rp-usermenu .inner{
  min-width:260px; max-width:min(92vw, 320px); max-height:calc(100vh - 24px); overflow:auto;
  background:var(--panel); color:var(--text);
  border:1px solid var(--border); border-radius:14px;
  box-shadow:0 12px 32px rgba(0,0,0,.35); padding:10px;
}
.um-head{ display:flex; align-items:center; gap:10px; padding:6px 6px 10px; border-bottom:1px solid var(--border); }
.um-avatar{ width:32px; height:32px; border-radius:999px; background:var(--panel-2); display:flex; align-items:center; justify-content:center; border:1px solid var(--border); }
.um-who{ min-width:0; }
.um-name{ font-weight:800; font-size:13px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.um-role{ font-size:12px; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }

.um-actions{ display:flex; flex-direction:column; gap:6px; padding:10px 4px 4px; }
.um-item{
  display:flex; align-items:center; justify-content:space-between; gap:10px;
  padding:8px 10px; border-radius:10px; border:1px solid var(--border);
  background:var(--panel-2); color:var(--text); text-decoration:none; cursor:pointer;
  font-weight:600; font-size:13px;
}
.um-item:hover{ filter:brightness(1.03); }
.um-item .hint{ font-weight:500; font-size:12px; color:var(--muted); }
.um-item.danger{ background:rgba(220,38,38,.08); border-color:rgba(220,38,38,.25); color:var(--text); }
.um-item.danger:hover{ filter:brightness(0.98); }

/* --- Brand Logo + wordmark --- */
.tb-brand{
  display:flex;
  align-items:center;
  gap:8px;
  padding-left:2px;
}
.tb-logo{
  width:28px;
  height:28px;
  display:block;
}
.tb-brand-text{
  display:none; /* mobile: icon only */
}

@media (min-width: 768px){
  .tb-logo{
    width:32px;
    height:32px;
  }
  .tb-brand-text{
    display:flex;
    flex-direction:column;
    line-height:1.1;
  }
  .tb-brand-line1{
    font-weight:800;
    font-size:15px;
    letter-spacing:0.03em;
  }
  .tb-brand-relia{
    color:var(--text);
  }
  .tb-brand-pro{
    color:var(--accent, #1C7ED6);
  }
  .tb-brand-tagline{
    margin-top:2px;
    font-size:10px;
    text-transform:uppercase;
    letter-spacing:0.16em;
    color:var(--muted);
    white-space:nowrap;
  }
}


/* Hide legacy topbar theme/help icons if present (we moved them into the user menu) */
#btnTheme, #btnHelp{ display:none !important; }
`.trim();
    const el = document.createElement("style");
    el.id = "rpTopbarShopStyles";
    el.textContent = css;
    document.head.appendChild(el);
  })();

  // ---------- TEMPLATE ----------
  function html(brandText, brandBadge, links) {
    const navItems = (links || [])
      .map((l) => `<li><a href="${l.href}">${l.label}</a></li>`)
      .join("");
    return `
<header class="topbar" data-rp>
  <div class="topbar-inner">
    <div class="tb-left">
      <button id="btnHamburger" class="tb-btn tb-icon" title="Menu" aria-label="Open menu">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18v2H3zM3 11h18v2H3zM3 16h18v2H3z"/></svg>
      </button>
 <div class="tb-brand">
  <img src="/img/logo.svg" class="tb-logo" alt="ReliaPro" />
  <div class="tb-brand-text">
    <div class="tb-brand-line1">
      <span class="tb-brand-relia">Relia</span><span class="tb-brand-pro">Pro</span>
    </div>
    <div class="tb-brand-tagline">Auto Repair Shop Management</div>
  </div>
</div>



    <!-- CENTER: Shop Tag (name only) -->
    <div class="tb-center">
      <button id="rpShopTag" class="tb-shoptag" type="button" aria-expanded="false" title="Shop details (read-only)">
        <span class="dot" aria-hidden="true"></span>
        <span class="name">Shop</span>
      </button>
    </div>

    <!-- RIGHT: User pill (opens dropdown menu) -->
    <div class="tb-right">
      <button id="rpUserPill" class="tb-userpill" type="button" aria-haspopup="menu" aria-expanded="false" hidden>
        <span class="up-avatar" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path fill="currentColor" d="M12 12a5 5 0 1 0-5-5 5 5 0 0 0 5 5Zm0 2c-4.33 0-8 2.17-8 5v1h16v-1c0-2.83-3.67-5-8-5Z"/>
          </svg>
        </span>
        <span class="up-text">User</span>
      </button>
    </div>
  </div>
</header>

<!-- User Menu (dropdown anchored to pill) -->
<div id="rpUserMenu" class="rp-usermenu" role="menu" aria-label="User menu" hidden>
  <div class="inner">
    <div class="um-head">
      <div class="um-avatar" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <path fill="currentColor" d="M12 12a5 5 0 1 0-5-5 5 5 0 0 0 5 5Zm0 2c-4.33 0-8 2.17-8 5v1h16v-1c0-2.83-3.67-5-8-5Z"/>
        </svg>
      </div>
      <div class="um-who">
        <div id="umName" class="um-name">User</div>
        <div id="umRoleSince" class="um-role">Role • Signed in: <span id="umSince">—</span></div>
      </div>
    </div>
    <nav class="um-actions">
      <button id="umTheme" class="um-item" role="menuitem" type="button">
        Theme <span class="hint" id="umThemeHint">Light</span>
      </button>
      <button id="umHelp" class="um-item" role="menuitem" type="button">
        Help & Capabilities
      </button>
      <a id="umSystem" class="um-item" role="menuitem" href="#" rel="nofollow">
        System Manager
      </a>
      <button id="umLogout" class="um-item danger" role="menuitem" type="button">
        Logout
      </button>
    </nav>
  </div>
</div>

<!-- Shop dropdown (read-only) -->
<div id="rpShopDrop" class="rp-shopdrop" role="region" aria-label="Shop details">
  <div class="inner">
    <div class="shop-head">
      <h3 class="shop-title" id="rpShName">Shop</h3>
      <div id="rpShStatus" class="status-chip" aria-live="polite">
        <span class="status-dot" aria-hidden="true"></span><span id="rpShOpen">Closed</span>
      </div>
    </div>
    <div class="shop-grid">
      <div class="kv"><label>Address</label><div id="rpShAddr">—</div></div>
      <div class="kv"><label>Contact</label><div id="rpShContact">—</div></div>
      <div class="kv" style="grid-column:1 / -1"><label>Hours</label><div id="rpShHours">—</div></div>
    </div>
  </div>
</div>

<div id="rpScrim" class="rp-scrim"></div>

<aside id="rpNav" class="rp-drawer left" aria-label="Main menu">
  <div class="rp-drawer-head">
    <div class="rp-drawer-title">Menu</div>
    <button id="rpNavClose" class="tb-btn tb-icon" title="Close menu" aria-label="Close menu">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" fill="none"/></svg>
    </button>
  </div>
  <div class="rp-drawer-body">
    <nav><ul class="rp-nav-list">${navItems}</ul></nav>
  </div>
</aside>

<aside id="rpHelp" class="rp-drawer right" aria-label="Help and about">
  <div class="rp-drawer-head">
    <div class="rp-drawer-title">Help & Capabilities</div>
    <button id="rpHelpClose" class="tb-btn tb-icon" title="Close help" aria-label="Close help">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" fill="none"/></svg>
    </button>
  </div>
  <div class="rp-drawer-body">
    <h3 style="margin:0 0 8px 0">What you can do here</h3>
    <ul style="margin:0 0 10px 18px; line-height:1.5">
      <li>Create and print QR labels that deep-link to assets.</li>
      <li>Manage assets (details, image, documents, work orders).</li>
      <li>Run and review inspections; build custom workflows.</li>
      <li>Use the mobile-friendly UI across devices.</li>
    </ul>
  </div>
</aside>`;
  }

  // ---------- NAV/HELP DRAWERS ----------
  function openDrawer(el) {
    if (!el) return;
    el.classList.add("open");
    $("#rpScrim")?.classList.add("open");
    document.body.classList.add("rp-modal-lock");
  }
  function closeAll(scope = document) {
    const nav = $("#rpNav", scope) || document.getElementById("rpNav");
    const help = $("#rpHelp", scope) || document.getElementById("rpHelp");
    [nav, help].forEach((d) => d && d.classList.remove("open"));
    $("#rpScrim", scope)?.classList.remove("open");
    document.body.classList.remove("rp-modal-lock");
  }

  // ---------- SHOP DATA HELPERS ----------
  const LS_SHOP = "relia.shop.details.cache.v1";
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  function joinClean(list, sep) { return (list||[]).map((x)=>String(x||"").trim()).filter(Boolean).join(sep); }
  function parseTimeToMinutes(str) {
    if (!str) return NaN;
    const s = String(str).toLowerCase().trim();
    const ampm = /am|pm/.test(s) ? s.slice(-2) : "";
    const clean = s.replace(/[^0-9:]/g, "");
    let [h,m] = clean.split(":").map((n)=>parseInt(n||"0",10));
    if (Number.isNaN(h)) return NaN; if (Number.isNaN(m)) m=0;
    if (ampm==="pm" && h<12) h+=12; if (ampm==="am" && h===12) h=0;
    return h*60 + m;
  }
  function isOpenNow(hours) {
    try {
      const dow = days[new Date().getDay()];
      const rec = hours?.[dow];
      if (!rec || !rec.open || !rec.close) return false;
      const nowM = new Date().getHours()*60 + new Date().getMinutes();
      const o = parseTimeToMinutes(rec.open); const c = parseTimeToMinutes(rec.close);
      if (isNaN(o)||isNaN(c)) return false;
      return c<o ? nowM>=o || nowM<c : nowM>=o && nowM<c;
    } catch (e) { return false; }
  }
  function hoursHTML(hours) {
    if (!hours) return "—";
    const order = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
    const today = days[new Date().getDay()];
    return order.map((d)=>{
      const r = hours[d] || {};
      const val = r.open && r.close ? `${r.open}–${r.close}` : "Closed";
      const bold = d===today ? ' style="font-weight:700"' : "";
      return `<div${bold}>${d}: ${val}</div>`;
    }).join("");
  }
  async function loadShop() {
    if (window.SHOP && (window.SHOP.name || window.SHOP.addr1)) return window.SHOP;
    try {
      const r = await fetch("/api/shop.php?_ts=" + Date.now(), { credentials:"same-origin", cache:"no-store" });
      if (r.ok) {
        const s = await r.json();
        try { localStorage.setItem(LS_SHOP, JSON.stringify(s)); } catch (e) {}
        return s;
      }
    } catch (e) {}
    try { const c = JSON.parse(localStorage.getItem(LS_SHOP) || "null"); if (c) return c; } catch (e) {}
    return { name:"Shop" };
  }
  function fillShopUI(shop) {
    const name = shop?.name || "Shop";
    const addr = joinClean([shop?.addr1, shop?.addr2, shop?.city, shop?.state, shop?.zip], ", ");
    const contact = joinClean([shop?.phone, shop?.email], " • ");
    const open = isOpenNow(shop?.hours);

    // Tag (name only)
    const tag = $("#rpShopTag");
    tag?.querySelector(".name")?.replaceChildren(document.createTextNode(name));
    tag?.classList.toggle("open", !!open);

    // Dropdown
    $("#rpShName")?.replaceChildren(document.createTextNode(name));
    const status = $("#rpShStatus");
    status?.classList.toggle("open", !!open);
    $("#rpShOpen")?.replaceChildren(document.createTextNode(open ? "Open" : "Closed"));
    $("#rpShAddr")?.replaceChildren(document.createTextNode(addr || "—"));
    $("#rpShContact")?.replaceChildren(document.createTextNode(contact || "—"));
    const h = $("#rpShHours"); if (h) h.innerHTML = hoursHTML(shop?.hours);
  }

  // ---------- CENTER DROP POSITION ----------
  function positionDrop() {
    const hdr = $("header.topbar[data-rp]");
    const drop = $("#rpShopDrop");
    if (!hdr || !drop) return;
    drop.style.top = hdr.getBoundingClientRect().bottom + "px";
  }

  // ---------- SESSION HELPERS ----------
  const LS_SIGNED_AT = "relia.auth.signed_at";
  async function getSession() {
    if (window.__getSessionShared) return await window.__getSessionShared();
    try {
      if (window.Auth && window.Auth.user) return window.Auth;
      const res = await fetch("/api/auth.php?action=session", { credentials: "same-origin", cache: "no-store" });
      if (!res.ok) return null;
      return await res.json();
    } catch { return null; }
  }
  function extractSignedAt(sess) {
    const raw =
      (sess && (sess.signedAt || sess.login_at || sess.session_started_at)) ||
      (sess && sess.iat ? (Number(sess.iat) * 1000) : null);
    let t = Number(raw);
    if (!t || Number.isNaN(t)) {
      const ls = Number(localStorage.getItem(LS_SIGNED_AT));
      t = !Number.isNaN(ls) && ls > 0 ? ls : Date.now();
      try { localStorage.setItem(LS_SIGNED_AT, String(t)); } catch (e) {}
    } else {
      try { localStorage.setItem(LS_SIGNED_AT, String(t)); } catch (e) {}
    }
    return t;
  }
  function fmtDuration(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d) return `${d}d ${h}h`;
    if (h) return `${h}h ${m}m`;
    return `${m}m`;
  }

  // ---------- USER PILL + MENU RENDER ----------
  let _userSinceTs = null;
  let _sinceTimer = null;
  let _systemHref = "system.html";

  function renderUserPill(sess, scope = document) {
    const pill = $("#rpUserPill", scope);
    const txt = pill?.querySelector(".up-text");
    if (!pill || !txt) return;
    if (!sess || !sess.user) {
      pill.classList.remove("show");
      pill.hidden = true;
      pill.setAttribute("aria-expanded", "false");
      hideUserMenu();
      return;
    }
    const u = sess.user || {};
    const name = u.name || u.email || u.username || "User";
    txt.textContent = name;
    pill.hidden = false;
    pill.classList.add("show");
  }

  function renderUserMenu(sess, scope = document) {
    const menu = $("#rpUserMenu", scope);
    if (!menu) return;
    const u = (sess && sess.user) || {};
    $("#umName", menu)?.replaceChildren(document.createTextNode(u.name || u.email || u.username || "User"));
    const role = u.role ? String(u.role).trim() : "User";
    _userSinceTs = extractSignedAt(sess);

    // Build role + since safely (no functions into replaceChildren)
    const roleSinceHost = $("#umRoleSince", menu);
    if (roleSinceHost) {
      roleSinceHost.replaceChildren(); // clear
      const span = document.createElement("div");
      span.className = "um-role";
      span.innerHTML = `${role} • Signed in: <span id="umSince">—</span>`;
      roleSinceHost.appendChild(span);
    }

    const setSince = () => {
      const node = $("#umSince", menu);
      if (node) node.replaceChildren(document.createTextNode(fmtDuration(Date.now() - _userSinceTs)));
    };
    setSince();
    if (_sinceTimer) clearInterval(_sinceTimer);
    _sinceTimer = setInterval(setSince, 60000);

    // Theme hint
    const hint = $("#umThemeHint", menu);
    const th = rootEl.getAttribute("data-theme") === "light" ? "Light" : "Dark";
    if (hint) hint.textContent = th;
  }

  function positionUserMenu() {
    const pill = $("#rpUserPill");
    const menu = $("#rpUserMenu");
    if (!pill || !menu || menu.hidden) return;

    const r = pill.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const inner = menu.querySelector(".inner");
    const measureRect = inner ? inner.getBoundingClientRect() : { width: 280, height: 200 };

    // Prefer right-align with the pill
    let left = r.right - measureRect.width + window.scrollX;
    // Clamp horizontally
    if (left + measureRect.width > window.scrollX + vw - 8) left = window.scrollX + vw - measureRect.width - 8;
    if (left < window.scrollX + 8) left = window.scrollX + 8;

    // Vertical placement (below the pill), clamp to viewport
    let top = r.bottom + 6 + window.scrollY;
    const maxTop = window.scrollY + vh - measureRect.height - 8;
    if (top > maxTop) top = Math.max(window.scrollY + 8, maxTop);

    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  function showUserMenu() {
    const menu = $("#rpUserMenu");
    const pill = $("#rpUserPill");
    if (!menu || !pill) return;

    // Show first (but invisible) so we can measure accurately
    menu.style.visibility = "hidden";
    menu.hidden = false;
    menu.classList.add("open");
    pill.setAttribute("aria-expanded", "true");

    requestAnimationFrame(() => {
      positionUserMenu();
      menu.style.visibility = ""; // now visible
    });
  }
  function hideUserMenu() {
    const menu = $("#rpUserMenu");
    const pill = $("#rpUserPill");
    if (!menu || !pill) return;
    menu.classList.remove("open");
    menu.hidden = true;
    pill.setAttribute("aria-expanded", "false");
  }
  function toggleUserMenu() {
    const menu = $("#rpUserMenu");
    if (!menu) return;
    (menu.classList.contains("open") ? hideUserMenu : showUserMenu)();
  }

  // ---------- Guard-aware waiting ----------
  function waitForAuthReady(timeoutMs) {
    return new Promise((resolve) => {
      if (window.Auth && window.Auth.user) return resolve(true);
      let done = false;
      const onReady = () => { if (!done) { done = true; window.removeEventListener("auth:ready", onReady); resolve(true); } };
      window.addEventListener("auth:ready", onReady, { once: true });
      if (timeoutMs > 0) {
        setTimeout(() => { if (!done) { done = true; window.removeEventListener("auth:ready", onReady); resolve(false); } }, timeoutMs);
      }
    });
  }

  // ---------- WIRING ----------
  function openDrop() { /* hoisted later in wire() */ }
  function closeDrop() { /* hoisted later in wire() */ }

  function wire(container) {
    const scope = container.ownerDocument || document;
    const scrim = $("#rpScrim", scope) || document.getElementById("rpScrim");
    const nav = $("#rpNav", scope) || document.getElementById("rpNav");
    const help = $("#rpHelp", scope) || document.getElementById("rpHelp");
    const userPill = $("#rpUserPill", scope);
    const userMenu = $("#rpUserMenu", scope);

    // Ensure CLOSED on mount
    closeAll(scope);
    $("#rpShopDrop")?.classList.remove("open");
    $("#rpShopTag")?.setAttribute("aria-expanded", "false");
    positionDrop();
    hideUserMenu();

    // Drawers
    $("#btnHamburger", scope)?.addEventListener("click", () => openDrawer(nav));
    $("#rpNavClose", scope)?.addEventListener("click", () => closeAll(scope));
    $("#rpHelpClose", scope)?.addEventListener("click", () => closeAll(scope));
    scrim?.addEventListener("click", (e) => { if (e.target === scrim) closeAll(scope); });
    scope.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeAll(scope);
        hideUserMenu();
        closeDrop();
      }
    });

    // Close nav when a link is clicked
    $$("#rpNav a", scope).forEach((a) => a.addEventListener("click", () => closeAll(scope)));

    // Center Shop Tag toggle
    const tag = $("#rpShopTag");
    const drop = $("#rpShopDrop");
    function _openDrop() { positionDrop(); drop.classList.add("open"); tag.setAttribute("aria-expanded", "true"); }
    function _closeDrop() { drop.classList.remove("open"); tag.setAttribute("aria-expanded", "false"); }
    function toggleDrop() { (drop.classList.contains("open") ? _closeDrop : _openDrop)(); }
    function clickAwayShop(e) {
      if (!drop.classList.contains("open")) return;
      if (e.target.closest("#rpShopDrop") || e.target.closest("#rpShopTag")) return;
      _closeDrop();
    }
    // expose for esc handler
    closeDrop = _closeDrop; openDrop = _openDrop;

    tag?.addEventListener("click", (e) => { e.preventDefault(); toggleDrop(); });

    // USER MENU: open/close + actions
    userPill?.addEventListener("click", (e) => { e.preventDefault(); toggleUserMenu(); });
    document.addEventListener("click", (e) => {
      if (!userMenu?.classList.contains("open")) return;
      if (e.target.closest("#rpUserMenu") || e.target.closest("#rpUserPill")) return;
      hideUserMenu();
    }, { capture: true });

    $("#umTheme", scope)?.addEventListener("click", () => {
      const next = rootEl.getAttribute("data-theme") === "light" ? "dark" : "light";
      setTheme(next);
      const hint = $("#umThemeHint", scope);
      if (hint) hint.textContent = next === "light" ? "Light" : "Dark";
    });
    $("#umHelp", scope)?.addEventListener("click", () => { hideUserMenu(); openDrawer(help); });
    $("#umSystem", scope)?.setAttribute("href", _systemHref);
    $("#umLogout", scope)?.addEventListener("click", async () => {
      try { await fetch("/api/auth.php?action=logout", { method: "POST", credentials: "same-origin" }); } catch (e) {}
      const next = encodeURIComponent(location.pathname + location.search);
      location.replace(`/public/login.html?logged_out=1&next=${next}`);
    });

    // Layout updates keep things in place
    const onLayout = () => { positionDrop(); positionUserMenu(); };
    window.addEventListener("resize", onLayout, { passive: true });
    document.addEventListener("scroll", onLayout, { passive: true });
    document.addEventListener("click", clickAwayShop, { capture: true });

    // Guard-aware user pill rendering:
    (async () => {
      await waitForAuthReady(1200);
      try {
        const sess = await getSession();
        renderUserPill(sess, scope);
        renderUserMenu(sess, scope);
      } catch (e) {}
    })();

    // Also re-render when the guard announces readiness later
    window.addEventListener("auth:ready", async () => {
      try {
        const sess = await getSession();
        renderUserPill(sess, scope);
        renderUserMenu(sess, scope);
      } catch (e) {}
    }, { once: true });
  }

  // ---------- MOUNT ----------
  function mount(container, options) {
    if (!container) return null;
    if (container.__relia_topbar_mounted) return container; // avoid duplicate
    container.__relia_topbar_mounted = true;

    const brandText =
      (options && options.brandText) || container.getAttribute("data-brand-text") || "ReliaPro";
    const brandBadge =
      (options && options.brandBadge) || container.getAttribute("data-brand-badge") || "Pro";
    _systemHref =
      (options && options.systemHref) || container.getAttribute("data-system-href") || "system.html";

    let links = options && options.links;
    if (!links) {
      const raw = container.getAttribute("data-links");
      if (raw) { try { links = JSON.parse(raw); } catch (e) { links = null; } }
    }
    if (!Array.isArray(links)) {
      links = [
        { href: "index.html", label: "🏠 Home" },
        { href: "assets.html", label: "🧰 Asset Manager" },
        { href: "labels.html", label: "🏷️ Label Manager" },
        { href: "agreements.html", label: "🤝🏻 Agreement Manager" },
        { href: "customers.html", label: "👤 Customer Manager" },
        { href: "workorders.html", label: "🛠️ Work Order Manager" },
        { href: "catalogs.html", label: "📚 Catalogs" },
      ];
    }

    container.innerHTML = html(brandText, brandBadge, links);
    wire(container);

    // Auto-load & fill shop details
    (async () => { try { fillShopUI(await loadShop()); } catch (e) {} })();

    return container;
  }

  // ---------- PUBLIC API ----------
  function open(which) {
    if (which === "help") return openDrawer(document.getElementById("rpHelp"));
    if (which === "nav") return openDrawer(document.getElementById("rpNav"));
    showUserMenu(); // default
  }
  function close() { closeAll(document); hideUserMenu(); }
  function setShopTag({ name, isOpen } = {}) {
    const tag = $("#rpShopTag");
    if (!tag) return;
    if (name) tag.querySelector(".name").textContent = name;
    tag.classList.toggle("open", !!isOpen);
    $("#rpShName")?.replaceChildren(document.createTextNode(name || "Shop"));
    $("#rpShStatus")?.classList.toggle("open", !!isOpen);
    $("#rpShOpen")?.replaceChildren(document.createTextNode(isOpen ? "Open" : "Closed"));
  }

  // Auto-mount everywhere
  function ready(fn) { if (document.readyState !== "loading") fn(); else document.addEventListener("DOMContentLoaded", fn); }
  ready(() => { $$("[data-relia-topbar]").forEach((el) => mount(el)); });

  // Refresh when external shop details update
  window.addEventListener("shop:updated", (e) => { try { fillShopUI(e.detail || {}); } catch (e2) {} });

  // Expose minimal API + a user refresh hook for SPA pages
  window.ReliaTopbar = {
    mount, setTheme, open, close, setShopTag,
    refreshUser: async () => {
      try {
        const sess = await getSession();
        renderUserPill(sess);
        renderUserMenu(sess);
      } catch (e) {}
    }
  };

})();
 //# sourceURL=/public/topbar.js
