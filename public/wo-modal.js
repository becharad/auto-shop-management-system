/* =============================================================================
 * ReliaPro — Work Order Modal (v3.17 + tabs split + signature)
 * File: /public/wo-modal.js
 * Last revision: 2025-10-22 (extended in UI only)
 *
 * Additions in this edit:
 *  • Split “Work Items & Billing” into 2 tabs: “Work Items” and “Billing”
 *  • Added “Signature” tab with a signature pad
 *  • Signature is saved into the WO as:
 *      - signatureDataUrl: <data:image/png;base64,...>
 *      - signatures: { customer: { dataUrl, at, by } }
 *    so /public/wo-print.js (or any print) can later render it
 *  • Kept *all* v3.17 behavior (totals, preview, discount column, etc.)
 * ============================================================================= */
(function () {
  if (window.WO) return;

  const API = "/api";
  const $ = (id) => document.getElementById(id);
  const noStore = (url) => url + (url.includes("?") ? "&" : "?") + "_ts=" + Date.now();
  const toast = (msg) => {
    const n = document.createElement("div");
    n.textContent = msg;
    Object.assign(n.style, {
      position: "fixed", bottom: "16px", left: "50%", transform: "translateX(-50%)",
      background: "var(--panel)", border: "1px solid var(--border)", color: "var(--text)",
      padding: "10px 14px", borderRadius: "10px", boxShadow: "0 8px 28px rgba(0,0,0,.35)",
      zIndex: 100000
    });
    document.body.appendChild(n);
    setTimeout(() => n.remove(), 1600);
  };
  // ---------- Auth / CSRF helpers (match CustomerDrawer pattern) --------------
  function getCsrfToken() {
    return (
      window.Auth?.csrf ||                         // primary source (CustomerDrawer)
      window.CSRF_TOKEN ||
      window.csrfToken ||
      window.csrf ||
      document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ||
      document.querySelector('meta[name="csrf"]')?.getAttribute("content") ||
      null
    );
  }

  function buildHeaders(extra = {}) {
    const headers = { ...extra };
    const csrf = getCsrfToken();
    if (csrf) {
      headers["X-CSRF"] = csrf;         // what your guard pattern uses
      headers["X-CSRF-Token"] = csrf;   // harmless legacy alias
    }
    return headers;
  }

  // ---------- Percent normalization ------------------------------------------
  function normalizeToPercent(val) {
    const n = Number(val);
    if (!isFinite(n) || n < 0) return null;
    return n <= 1 ? n * 100 : n;
  }

  // ---- Config ----------------------------------------------------------------
  const SHOP_DEFAULT_LABOR_RATE = 120; // can be overridden per WO via UI

  // ---- State -----------------------------------------------------------------
  let current = null;
  let onSavedCb = null;
  let ownersCache = [];
  let assetPick = null;
  let searchAbort = null;
  let searchList = [];
  let selIndex = -1;
  let pendingCustomerId = null;
  let shopTaxRatePct = null;
  let shopLaborRate = null;
  let dirty = false;
  let hydrating = false;
  let activeTab = "wo";

  // signature pad state
  let sigPadInited = false;
  let sigIsDrawing = false;
  let sigCanvas = null;
  let sigCtx = null;

  // ---- Scoped CSS ------------------------------------------------------------
  (function injectStyles() {
    if (document.getElementById("woV317Styles")) return;
    const css = `
.hidden{display:none!important}
.wo-tabbar{display:flex;gap:8px;padding:8px 10px;border-top:1px solid var(--border);border-bottom:1px solid var(--border);background:var(--panel);position:sticky;top:var(--wo-tabbar-stick-top,0);z-index:3;}
.wo-tabbar .tab{padding:8px 12px;border-radius:10px;border:1px solid var(--border);background:var(--panel);cursor:pointer;}
.wo-tabbar .tab.active{outline:2px solid var(--accent);}
.wo-form-grid{display:grid;gap:12px;grid-template-columns:repeat(12,1fr);} 
.col-status-top{grid-column:1 / -1;}
.col-asset{grid-column:span 6;} .col-cust{grid-column:span 6;}
.col-sum{grid-column:span 8;} .col-tech{grid-column:span 4;}
/* Arrival row: full-width block with two inner columns for date+time */
.col-arr{grid-column:1 / -1;}
.col-due{grid-column:span 6;} .col-dep{grid-column:span 6;}
.col-mi{grid-column:span 6;} .col-mo{grid-column:span 6;}
.col-notes{grid-column:1 / -1;}
@media (max-width:900px){.col-status-top,.col-asset,.col-cust,.col-sum,.col-tech,.col-arr,.col-due,.col-dep,.col-mi,.col-mo,.col-notes{grid-column:1 / -1;}}

.asset-search{position:relative;}
.asset-search .searchrow{display:flex;gap:8px;}
.asset-search .results{position:absolute;top:100%;left:0;right:0;margin-top:4px;border:1px solid var(--border);background:var(--panel);border-radius:12px;max-height:300px;overflow:auto;z-index:100001;box-shadow:0 10px 30px rgba(0,0,0,.35);padding:4px;}
.asset-search .result{padding:10px;cursor:pointer;display:flex;justify-content:space-between;gap:10px;border-radius:10px;}
.asset-search .result:hover,.asset-search .result[aria-selected="true"]{background:var(--panel-2);} 
.asset-chip{font-size:.9rem;opacity:.9;margin-top:4px;}

.items-stack{display:flex;flex-direction:column;gap:10px;}
.item{border:1px solid var(--border);border-radius:12px;background:var(--panel);overflow:hidden;}
.item summary{list-style:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-bottom:1px solid var(--border);cursor:pointer;}
.item summary::-webkit-details-marker{display:none}
.item[data-odd="0"] summary{background:linear-gradient(90deg, rgba(78,161,255,.08), transparent 40%);} 
.item .item-body{padding:10px 12px;}
.row{display:grid;gap:8px;grid-template-columns:1fr;}
.row.two{grid-template-columns:repeat(2,1fr);} .row.three{grid-template-columns:repeat(3,1fr);} 
@media (max-width:760px){.row.two,.row.three{grid-template-columns:1fr;}}

.item .right{text-align:right;}
.item .pill{display:inline-block;padding:2px 8px;border-radius:999px;border:1px solid var(--border);opacity:.85;}
.checkrow{align-items:center;}
.checkgroup{display:inline-flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--border);border-radius:10px;white-space:nowrap;}
.checkgroup input[type="checkbox"]{width:18px;height:18px;}
.parts-wrap{display:flex;flex-direction:column;gap:8px;}
.part-row{display:grid;gap:8px;grid-template-columns:1.3fr .5fr .7fr .8fr auto;align-items:end;}
.part_lineTotal{padding:6px 8px;border:1px dashed var(--border);border-radius:10px;text-align:right;}
.part_add,.part_remove,.it_remove{padding:6px 10px;border:1px solid var(--border);border-radius:10px;background:var(--panel-2);color:var(--text);} 

/* Billing */
#woBillingWrap .section{margin-bottom:12px;}

/* Totals (bi-column table) */
.totals{display:grid;grid-template-columns:1fr;gap:8px;}
.totals .rowline{display:flex;justify-content:space-between;align-items:center;gap:8px;
  padding:6px 8px;border:1px dashed var(--border);border-radius:10px;transition:background .15s ease;}
.totals .rowline.changed{background:var(--panel-2);}
.totals .rowline.head{border-style:solid;background:var(--panel);font-weight:600;}
.totals .rowline .val.bi{
  display:grid;
  grid-template-columns: minmax(8ch,1fr) minmax(8ch,1fr);
  column-gap:12px;
  justify-items:end; align-items:center;
  font-variant-numeric: tabular-nums;
}
.totals .rowline .val.bi .th{opacity:.8;}
/* Hide the second column entirely when there is no discount */
#totalsBox:not(.has-discount) .val.bi .after,
#totalsBox:not(.has-discount) .val.bi .col-after { display:none; }
.you-saved{margin-top:4px;text-align:right;opacity:.95;}

.val{font-variant-numeric: tabular-nums;}
.val .saved{font-weight:600;}
.val .preview{font-style:normal; opacity:.95; margin-left:8px; color:var(--accent);} 
.val .preview:before{content:"(";opacity:.6;margin-right:2px}
.val .preview:after{content:")";opacity:.6;margin-left:2px}

/* Signature tab */
.sig-pad{border:1px dashed var(--border);border-radius:12px;background:var(--panel);height:180px;position:relative;overflow:hidden;}
.sig-pad canvas{width:100%;height:100%;display:block;touch-action:none;cursor:crosshair;}
.sig-pad .sig-hint{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;opacity:.35;font-size:.9rem;}
.sig-saved{margin-top:6px;font-size:.85rem;color:var(--accent);}
`;
    const style = document.createElement("style");
    style.id = "woV317Styles";
    style.innerHTML = css;
    document.head.appendChild(style);
  })();

  // -------------------- Shop defaults ----------------------------------------
  async function loadShopDefaults() {
    try {
      if (window.Shop && typeof window.Shop.getTaxRate === 'function') {
        const r = await window.Shop.getTaxRate();
        if (r != null) shopTaxRatePct = normalizeToPercent(r);
      }
      if (window.Shop && typeof window.Shop.getLaborRate === 'function') {
        const lr = await window.Shop.getLaborRate();
        if (isFinite(lr)) shopLaborRate = Number(lr);
      }
    } catch { }

    if (shopTaxRatePct == null || shopLaborRate == null) {
      const tryUrls = [`${API}/shop.php`, `${API}/settings.php`, `${API}/shop/settings.php`, `/shop.json`];
      for (const u of tryUrls) {
        try {
          const res = await fetch(noStore(u), { cache: 'no-store' });
          if (!res.ok) continue;
          const js = await res.json();
          if (shopTaxRatePct == null) {
            if (typeof js.tax_percent === 'number') shopTaxRatePct = normalizeToPercent(js.tax_percent);
            else if (typeof js.taxRate === 'number') shopTaxRatePct = normalizeToPercent(js.taxRate);
            else if (js.shop && typeof js.shop.taxRate === 'number') shopTaxRatePct = normalizeToPercent(js.shop.taxRate);
          }
          if (shopLaborRate == null) {
            if (isFinite(js.laborRate)) shopLaborRate = Number(js.laborRate);
            else if (js.shop && isFinite(js.shop.laborRate)) shopLaborRate = Number(js.shop.laborRate);
          }
          if (shopTaxRatePct != null && shopLaborRate != null) break;
        } catch { }
      }
    }

    if (!current?.id && $("wo_tax_rate") && shopTaxRatePct != null) {
      $("wo_tax_rate").value = round2(shopTaxRatePct);
      markDirtyAndPreview();
    }
    if (!current?.id && $("wo_defaultLaborRate") && shopLaborRate != null) {
      current.defaultLaborRate = shopLaborRate;
      $("wo_defaultLaborRate").value = shopLaborRate;
      markDirtyAndPreview();
    }
  }

  // -------------------- Signature Pad ----------------------------------------
  function initSignaturePad() {
    if (sigPadInited) return;
    sigCanvas = $("wo_sig_canvas");
    if (!sigCanvas) return;
    sigCtx = sigCanvas.getContext("2d");
    sigCtx.lineWidth = 2;
    sigCtx.lineJoin = "round";
    sigCtx.lineCap = "round";

    const getPos = (e) => {
      const rect = sigCanvas.getBoundingClientRect();
      return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top
      };
    };

    sigCanvas.addEventListener("pointerdown", (e) => {
      const hint = sigCanvas.parentElement.querySelector(".sig-hint");
      if (hint) hint.style.display = "none";
      sigIsDrawing = true;
      const p = getPos(e);
      sigCtx.beginPath();
      sigCtx.moveTo(p.x, p.y);
      sigCanvas.setPointerCapture(e.pointerId);
    });
    sigCanvas.addEventListener("pointermove", (e) => {
      if (!sigIsDrawing) return;
      const p = getPos(e);
      sigCtx.lineTo(p.x, p.y);
      sigCtx.stroke();
    });
    const endDrawing = (e) => {
      if (!sigIsDrawing) return;
      sigIsDrawing = false;
      if (sigCanvas) {
        const dataUrl = sigCanvas.toDataURL("image/png");
        const signerName = $("wo_sig_name")?.value || "";
        current.signatureDataUrl = dataUrl;
        current.signatures = {
          ...(current.signatures || {}),
          customer: {
            dataUrl,
            at: new Date().toISOString(),
            by: signerName
          }
        };
        const saved = $("wo_sig_saved");
        if (saved) saved.classList.remove("hidden");
        markDirty(); // we changed the WO but no need to preview totals
      }
    };
    sigCanvas.addEventListener("pointerup", endDrawing);
    sigCanvas.addEventListener("pointerleave", endDrawing);

    const clearBtn = $("wo_sig_clear");
    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        clearSignatureCanvas();
        current.signatureDataUrl = null;
        if (current.signatures?.customer) {
          current.signatures.customer.dataUrl = null;
        }
        const saved = $("wo_sig_saved");
        if (saved) saved.classList.add("hidden");
        markDirty();
      });
    }

    const nameInput = $("wo_sig_name");
    if (nameInput) {
      nameInput.addEventListener("input", () => {
        current.signatures = current.signatures || {};
        current.signatures.customer = current.signatures.customer || {};
        current.signatures.customer.by = nameInput.value;
        markDirty();
      });
    }

    sigPadInited = true;
  }

  function clearSignatureCanvas() {
    if (!sigCanvas || !sigCtx) return;
    sigCtx.clearRect(0, 0, sigCanvas.width, sigCanvas.height);
    const hint = sigCanvas.parentElement.querySelector(".sig-hint");
    if (hint) hint.style.display = "";
  }

  function paintSignatureFromCurrent() {
    initSignaturePad();
    if (!sigCanvas || !sigCtx) return;
    clearSignatureCanvas();
    const dataUrl =
      current?.signatureDataUrl ||
      current?.signature ||
      current?.signatures?.customer?.dataUrl ||
      null;
    const nameInput = $("wo_sig_name");
    if (nameInput) {
      nameInput.value = current?.signatures?.customer?.by || "";
    }
    if (!dataUrl) return;
    const img = new Image();
    img.onload = () => {
      clearSignatureCanvas();
      sigCtx.drawImage(img, 0, 0, sigCanvas.width, sigCanvas.height);
      const saved = $("wo_sig_saved");
      if (saved) saved.classList.remove("hidden");
      const hint = sigCanvas.parentElement.querySelector(".sig-hint");
      if (hint) hint.style.display = "none";
    };
    img.src = dataUrl;
  }

  // -------------------- Mount -------------------------------------------------
  function mount() {
    if ($("woDrawer")) return;

    const html = `
    <div id="woDrawer" class="wo-drawer" aria-hidden="true">
      <div class="scrim" data-close></div>
      <section class="panel" role="dialog" aria-modal="true" aria-labelledby="woDrawerTitle">
        <div class="panel-header" style="padding:10px; display:flex; align-items:center; justify-content:space-between; gap:12px;">
          <h4 id="woDrawerTitle" class="panel-title">New Work Order</h4>
          <button class="btn" id="woDrawerClose">Close</button>
        </div>

        <div class="wo-tabbar" role="tablist">
          <button class="tab active" data-tab="wo" aria-selected="true">Work Order</button>
          <button class="tab" data-tab="items" aria-selected="false">Work Items</button>
          <button class="tab" data-tab="billing" aria-selected="false">Billing</button>
          <button class="tab" data-tab="sign" aria-selected="false">Signature</button>
        </div>

        <div class="panel-body" style="padding:12px;">
          <!-- Work Order tab -->
          <div id="woFormWrap">
            <form id="woForm" onsubmit="return false">
              <div class="wo-form-grid">
                <div class="col-status-top">
                  <label>Status</label>
                  <select id="wo_status" style="max-width:340px;">
                    <option value="request">Request</option>
                    <option value="estimate">Estimate</option>
                    <option value="awaiting_approval">Awaiting Approval</option>
                    <option value="parts_hold">Parts Hold</option>
                    <option value="in_bay">In Bay</option>
                    <option value="done">Done</option>
                  </select>
                </div>

                <!-- Asset + Customer -->
                <div class="col-asset">
                  <label>Asset (search & select)</label>
                  <div class="asset-search">
                    <div class="searchrow">
                      <input id="wo_assetSearch" type="text" placeholder="Search by plate, VIN, year/make/model…" autocomplete="off"/>
                      <button type="button" class="btn" id="wo_assetClear">Clear</button>
                    </div>
                    <div id="wo_assetResults" class="results hidden" role="listbox"></div>
                    <input type="hidden" id="wo_assetId" />
                  </div>
                </div>
                <div class="col-cust">
                  <label>Customer (owner of asset)</label>
                  <select id="wo_customerId" disabled>
                    <option value="">Select an asset first…</option>
                  </select>
                  <div class="asset-chip" id="wo_ownerHelp"></div>
                  <div class="asset-chip" id="wo_assetChip"></div>
                </div>

                <!-- Summary + Tech -->
                <div class="col-sum">
                  <label>Summary*</label>
                  <input id="wo_summary" type="text" />
                </div>
                <div class="col-tech">
                  <label>Assigned Tech</label>
                  <input id="wo_assignedTo" type="text" />
                </div>

                <!-- Arrival: date + time -->
                <div class="col-arr">
                  <label>Arrival</label>
                  <div class="row two">
                    <input id="wo_arrivalDate" type="date" />
                    <input id="wo_arrivalTime" type="time" step="60" />
                  </div>
                </div>

                <!-- Due + Departure on same line -->
                <div class="col-due">
                  <label>Due Date</label>
                  <input id="wo_dueDate" type="date" />
                </div>
                <div class="col-dep">
                  <label>Departure Date</label>
                  <input id="wo_departureDate" type="date" />
                </div>

                <!-- Mileage on same line -->
                <div class="col-mi">
                  <label>Mileage In</label>
                  <input id="wo_mileageIn" type="number" min="0" step="1" />
                </div>
                <div class="col-mo">
                  <label>Mileage Out</label>
                  <input id="wo_mileageOut" type="number" min="0" step="1" />
                </div>

                <!-- Notes -->
                <div class="col-notes">
                  <label>Other Information</label>
                  <textarea id="wo_description" rows="5" placeholder="Notes, observations, special instructions…"></textarea>
                </div>
              </div>

              <div class="actions" style="display:flex; gap:8px; justify-content:flex-end; padding-top:8px;">
                <button type="button" class="btn btn-primary" id="woSave">Save</button>
                <button type="button" class="btn" id="woCancel">Cancel</button>
              </div>
            </form>
          </div>

          <!-- Work Items tab -->
          <div id="woItemsWrap" class="hidden">
            <div class="section">
              <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:8px; gap:8px; flex-wrap:wrap;">
                <h5 style="margin:0">Work Items</h5>
                <div style="display:flex; align-items:center; gap:8px;">
                  <label for="wo_defaultLaborRate" style="font-size:.9rem; opacity:.9;">Default Labor Rate ($/hr)</label>
                  <input id="wo_defaultLaborRate" type="number" min="0" step="1" style="width:120px;"/>
                  <button type="button" class="btn" id="woAddItem">+ Add Work Item</button>
                </div>
              </div>
              <div class="items-stack" id="wo_items_stack"></div>
            </div>
            <div class="actions" style="display:flex; gap:8px; justify-content:flex-end; padding-top:8px;">
              <button type="button" class="btn btn-primary" id="woSaveItems">Save</button>
            </div>
          </div>

          <!-- Billing tab -->
          <div id="woBillingWrap" class="hidden">
            <div class="section">
              <div class="card">
                <h6>Payment</h6>
                <div class="row two">
                  <div>
                    <label>Status</label>
                    <select id="wo_pay_status">
                      <option value="unbilled">Unbilled</option>
                      <option value="invoiced">Invoiced</option>
                      <option value="partial">Partial</option>
                      <option value="paid">Paid</option>
                      <option value="refunded">Refunded</option>
                      <option value="writeoff">Write-off</option>
                    </select>
                  </div>
                  <div>
                    <label>Method</label>
                    <select id="wo_pay_method">
                      <option value="">—</option>
                      <option>Cash</option><option>Card</option><option>Check</option>
                      <option>ACH</option><option>Financing</option><option>Other</option>
                    </select>
                  </div>
                  <div>
                    <label>Tax Rate (%)</label>
                    <input id="wo_tax_rate" type="number" step="0.01" min="0" max="100" value="0" />
                  </div>
                  <div>
                    <label>Discount ($)</label>
                    <input id="wo_discount" type="number" step="1" min="0" value="0" />
                  </div>
                  <div>
                    <label>Deposit ($)</label>
                    <input id="wo_deposit" type="number" step="1" min="0" value="0" />
                  </div>
                </div>
              </div>
            </div>

            <div class="section">
              <div class="card">
                <h6>Totals</h6>
                <div class="totals" id="totalsBox">
                  <div class="rowline head" aria-hidden="true">
                    <span></span>
                    <span class="val bi">
                      <span class="th">Original</span>
                      <span class="th after">After discount</span>
                    </span>
                  </div>

                  ${["labor","parts","fees","subtotal","discount","tax","total","deposit","balance"].map(k => `
                    <div class="rowline" data-key="${k}">
                      <span>${labelFor(k)}</span>
                      <span class="val bi">
                        <span class="saved" id="sv_${k}">$0.00</span>
                        <span class="col-after" id="af_${k}"></span>
                      </span>
                    </div>
                  `).join("")}
                </div>

                <div id="youSaved" class="you-saved hidden"></div>
              </div>
            </div>

            <div class="actions" style="display:flex; gap:8px; justify-content:flex-end; padding-top:8px;">
              <button type="button" class="btn btn-primary" id="woSaveBilling">Save</button>
            </div>
          </div>

          <!-- Signature tab -->
          <div id="woSignWrap" class="hidden">
            <div class="section">
              <h6>Customer Signature</h6>
              <p style="margin-top:0;opacity:.85;">Have the customer sign below. The image will be saved on this Work Order and can be shown in print.</p>
              <div class="sig-pad" id="wo_sig_pad">
                <canvas id="wo_sig_canvas" width="600" height="180"></canvas>
                <div class="sig-hint">Sign here</div>
              </div>
              <div style="display:flex; gap:8px; margin-top:8px; flex-wrap:wrap;">
                <input id="wo_sig_name" type="text" placeholder="Signer name (optional)" style="min-width:200px;">
                <button type="button" class="btn" id="wo_sig_clear">Clear</button>
              </div>
              <div id="wo_sig_saved" class="sig-saved hidden">Signature captured.</div>
            </div>
            <div class="actions" style="display:flex; gap:8px; justify-content:flex-end; padding-top:8px;">
              <button type="button" class="btn btn-primary" id="woSaveSign">Save</button>
            </div>
          </div>

        </div>
      </section>
    </div>`;
    const wrap = document.createElement("div");
    wrap.innerHTML = html;
    document.body.appendChild(wrap.firstElementChild);

    // dialog basics
    const scrim = $("woDrawer").querySelector(".scrim");
    scrim.addEventListener("click", (e) => { if (e.target === scrim) close(); });
    $("woDrawerClose").addEventListener("click", close);
    $("woCancel").addEventListener("click", close);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });

    // tabs (now 4 tabs)
    Array.from(document.querySelectorAll(".wo-tabbar .tab")).forEach(btn => btn.addEventListener("click", () => setTab(btn.dataset.tab)));

    // save (now 4 save buttons)
    ["woSave", "woSaveItems", "woSaveBilling", "woSaveSign"].forEach(id => $(id).addEventListener("click", (e) => { e.preventDefault(); save(); }));

    // work items
    $("woAddItem").addEventListener("click", addItemRow);

    // default labor rate
    $("wo_defaultLaborRate").addEventListener("input", () => {
      if (hydrating) return;
      const v = +($("wo_defaultLaborRate").value || 0) || 0;
      current.defaultLaborRate = v;
      markDirtyAndPreview();
    });

    // totals recompute fields
    ["wo_tax_rate", "wo_discount", "wo_deposit"].forEach(id => {
      $(id).addEventListener("input", () => { if (!hydrating) markDirtyAndPreview(); });
    });

    // WO form changes toggle preview (includes arrival date/time)
    $("woForm").addEventListener("input", () => { if (!hydrating) markDirtyAndPreview(); });

    // asset search events
    $("wo_assetSearch").addEventListener("input", onAssetSearchInput);
    $("wo_assetSearch").addEventListener("focus", onAssetSearchInput);
    $("wo_assetSearch").addEventListener("keydown", onAssetSearchKeyNav);
    $("wo_assetClear").addEventListener("click", clearAsset);

    // click-outside to close results
    document.addEventListener("click", (e) => {
      const box = $("wo_assetResults");
      const container = e.target.closest?.(".asset-search");
      if (!container && !box.classList.contains("hidden")) hideAssetResults();
    });

    // owner selection change
    $("wo_customerId").addEventListener("change", () => { if (!hydrating) { current.customerId = $("wo_customerId").value || null; markDirty(); } });

    // init signature pad once DOM exists
    initSignaturePad();

    // load shop defaults
    loadShopDefaults();
  }

  // -------------------- Tabs --------------------------------------------------
  function setTab(name) {
    activeTab = name;
    Array.from(document.querySelectorAll(".wo-tabbar .tab")).forEach(b => {
      const active = b.dataset.tab === name;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
    });
    $("woFormWrap").classList.toggle("hidden", name !== "wo");
    $("woItemsWrap").classList.toggle("hidden", name !== "items");
    $("woBillingWrap").classList.toggle("hidden", name !== "billing");
    $("woSignWrap").classList.toggle("hidden", name !== "sign");

    if (name === "items") {
      renderItems(current.items || []);
      refreshSavedTotalsUI();
      showPreviewIfDirty();
    } else if (name === "billing") {
      refreshSavedTotalsUI();
      showPreviewIfDirty();
    } else if (name === "sign") {
      paintSignatureFromCurrent();
    }
  }

  // -------------------- Asset search + owners --------------------------------
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
  const doSearch = debounce(async (q) => { await searchAssets(q); }, 180);

  async function onAssetSearchInput() {
    const q = $("wo_assetSearch").value.trim();
    selIndex = -1;
    const box = $("wo_assetResults");
    if (!q || q.length < 2) { hideAssetResults(); return; }
    await doSearch(q);
    if (searchList.length) box.classList.remove("hidden");
  }

  function onAssetSearchKeyNav(e) {
    const box = $("wo_assetResults"); const len = searchList.length;
    if (box.classList.contains("hidden") || !len) return;
    if (e.key === "ArrowDown") { e.preventDefault(); selIndex = (selIndex + 1) % len; highlightResult(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); selIndex = (selIndex - 1 + len) % len; highlightResult(); }
    else if (e.key === "Enter") { e.preventDefault(); if (selIndex >= 0 && selIndex < len) { const id = getAssetId(searchList[selIndex]); if (id) selectAssetFromCache(id); } }
    else if (e.key === "Escape") { hideAssetResults(); }
  }

  function highlightResult() {
    const box = $("wo_assetResults");
    Array.from(box.querySelectorAll(".result")).forEach((el, i) => {
      el.setAttribute("aria-selected", i === selIndex ? "true" : "false");
      if (i === selIndex) el.scrollIntoView({ block: "nearest" });
    });
  }

  function hideAssetResults() { const box = $("wo_assetResults"); box.classList.add("hidden"); box.innerHTML = ""; searchList = []; selIndex = -1; }

  async function searchAssets(q) {
    try {
      if (searchAbort) searchAbort.abort();
      searchAbort = new AbortController();
      const res = await fetch(noStore(`${API}/assets.php?q=${encodeURIComponent(q)}`), { signal: searchAbort.signal, cache: "no-store" });
      if (!res.ok) throw new Error("search " + res.status);
      const raw = await res.json();
      const arr = Array.isArray(raw) ? raw : [];
      const qlc = q.toLowerCase();
      const matches = (a) => {
        const id = (getAssetId(a) || "").toLowerCase();
        const year = String(a.year || a.modelYear || "").toLowerCase();
        const make = String(a.make || a.brand || "").toLowerCase();
        const model = String(a.model || a.body || "").toLowerCase();
        const name = String(a.name || "").toLowerCase();
        const plate = String(a.plate || a.license || "").toLowerCase();
        const vin = String(a.vin || "").toLowerCase();
        const hay = `${id} ${year} ${make} ${model} ${name} ${plate} ${vin}`;
        return hay.includes(qlc);
      };
      searchList = arr.filter(a => !!getAssetId(a)).filter(matches).slice(0, 20);
      renderAssetResults(searchList);
    } catch (e) { if (e.name !== "AbortError") console.warn(e); }
  }

  function getAssetId(a) { return (a && (a.id || a.assetId || a.asset_id || a.vehId || a.vehicleId || a.code)) || ""; }

  function assetLabel(a) {
    const id = getAssetId(a) || a;
    const year = a.year || a.modelYear || "";
    const make = a.make || a.brand || "";
    const model = a.model || a.body || "";
    const name = a.name || [year, make, model].filter(Boolean).join(" ").trim();
    const plate = a.plate || a.license || "";
    const vin = a.vin || "";
    const tail = plate ? ` • ${plate}` : (vin ? ` • ${vin.substring(0, 8)}…` : "");
    return ((name || id) + (id ? ` (${id})` : "") + tail).trim();
  }

  function renderAssetResults(list) {
    const box = $("wo_assetResults");
    if (!list.length) { hideAssetResults(); return; }
    box.innerHTML = list.map((a, i) => {
      const id = escapeHtml(getAssetId(a));
      const label = escapeHtml(assetLabel(a));
      return `<div class="result" data-id="${id}" data-idx="${i}" role="option">${label}</div>`;
    }).join("");
    box.classList.remove("hidden"); selIndex = -1;

    Array.from(box.querySelectorAll(".result")).forEach(el => {
      el.addEventListener("pointerdown", (ev) => { ev.preventDefault(); const id = el.getAttribute("data-id"); if (id) selectAssetFromCache(id); });
      el.addEventListener("click", (ev) => { ev.preventDefault(); const id = el.getAttribute("data-id"); if (id) selectAssetFromCache(id); });
    });
  }

  async function selectAssetFromCache(id) {
    const a = searchList.find(r => getAssetId(r) === id);
    if (a) { await applySelectedAsset(a); hideAssetResults(); return; }
    await selectAssetById(id); hideAssetResults();
  }

  async function fetchAssetByParam(param, id) {
    const url = noStore(`${API}/assets.php?${param}=${encodeURIComponent(id)}`);
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(param + " fetch " + r.status);
    const a = await r.json();
    if (!getAssetId(a)) throw new Error("asset missing id via " + param);
    return a;
  }

  async function selectAssetById(id) {
    const params = ['id', 'assetId', 'code', 'vehicleId', 'vehId'];
    let a = null; let lastErr = null;
    for (const p of params) {
      try { a = await fetchAssetByParam(p, id); break; } catch (e) { lastErr = e; }
    }
    if (!a) {
      console.warn('All asset fetch params failed', lastErr);
      selectAssetLoose(id);
      return;
    }
    await applySelectedAsset(a);
  }

  function selectAssetLoose(id) {
    assetPick = { id }; current.assetId = id;
    $("wo_assetId").value = id; $("wo_assetSearch").value = `Asset ${id}`; $("wo_assetChip").textContent = `Selected: ${id}`;
    loadOwnersForAsset(id);
    markDirty();
  }

  async function applySelectedAsset(a) {
    assetPick = a; const id = getAssetId(a);
    current.assetId = id; $("wo_assetId").value = id; $("wo_assetSearch").value = assetLabel(a); $("wo_assetChip").textContent = `Selected: ${escapeHtml(assetLabel(a))}`;
    await loadOwnersForAsset(id);
    if (ownersCache.length === 1 && !current.customerId && !pendingCustomerId) {
      current.customerId = ownersCache[0].id; $("wo_customerId").value = current.customerId;
    }
    markDirty();
  }

  function clearAsset() { assetPick = null; current.assetId = null; $("wo_assetId").value = ""; $("wo_assetSearch").value = ""; $("wo_assetChip").textContent = ""; ownersCache = []; fillOwnerSelect(""); hideAssetResults(); markDirty(); }

  async function loadOwnersForAsset(assetId) {
    ownersCache = []; const sel = $("wo_customerId");
    sel.innerHTML = `<option value="">Loading owners…</option>`; sel.disabled = true;
    if (!assetId) { sel.innerHTML = `<option value="">Select an asset first…</option>`; $("wo_ownerHelp").textContent = ""; return; }

    let assetOwners = [];
    try { const r = await fetch(noStore(`${API}/assets.php?id=${encodeURIComponent(assetId)}`), { cache: "no-store" }); if (r.ok) { const a = await r.json(); assetOwners = deriveOwnersFromAsset(a); } } catch { }

    let custOwners = [];
    try {
      const rc = await fetch(noStore(`${API}/customers.php`), { cache: "no-store" });
      if (rc.ok) {
        const customers = await rc.json();
        custOwners = deriveOwnersFromCustomersList(assetId, customers);
        const byId = new Map(customers.map(c => [(c.id || c.customerId), (c.name || [c.firstName, c.lastName].filter(Boolean).join(" ") || c.company || c.id)]));
        const merged = new Map();
        assetOwners.concat(custOwners).forEach(o => { const id = o.id; const name = o.name || byId.get(id) || id; merged.set(id, { id, name }); });
        ownersCache = Array.from(merged.values());
      } else { ownersCache = assetOwners; }
    } catch { ownersCache = assetOwners; }

    fillOwnerSelect(current.customerId || pendingCustomerId || ""); pendingCustomerId = null;
  }

  function deriveOwnersFromAsset(a) {
    const ids = new Set(); if (a) {
      if (a.ownerId) ids.add(a.ownerId); if (a.customerId) ids.add(a.customerId);
      const pluck = (arr) => arr.forEach(x => { if (!x) return; if (typeof x === "string") ids.add(x); else if (x.id) ids.add(x.id); else if (x.customerId) ids.add(x.customerId); });
      if (Array.isArray(a.owners)) pluck(a.owners); if (Array.isArray(a.customers)) pluck(a.customers); if (Array.isArray(a.linkedCustomers)) pluck(a.linkedCustomers);
    }
    return Array.from(ids).map(id => ({ id }));
  }

  function deriveOwnersFromCustomersList(assetId, customers) {
    const out = [];
    (customers || []).forEach(c => {
      const lid = c.linkedAssetIds || c.linkedAssets || [];
      if (Array.isArray(lid) && lid.includes(assetId)) out.push({ id: (c.id || c.customerId), name: (c.name || [c.firstName, c.lastName].filter(Boolean).join(" ") || c.company || (c.id || c.customerId)) });
    });
    return out;
  }

  function fillOwnerSelect(selectedId) {
    const sel = $("wo_customerId"); const help = $("wo_ownerHelp");
    if (ownersCache.length) {
      sel.disabled = false;
      sel.innerHTML = `<option value="">— Select owner —</option>` + ownersCache.map(o => `<option value="${escapeHtml(o.id)}" ${o.id === selectedId ? "selected" : ""}>${escapeHtml(o.name || o.id)}</option>`).join("");
      if (selectedId) sel.value = selectedId;
      current.customerId = sel.value || null;
      help.textContent = "";
    } else {
      sel.disabled = true; sel.innerHTML = `<option value="">No owners for this asset</option>`;
      setTimeout(() => {
        const link = document.getElementById("wo_ownerCreateLink");
        if (link) link.addEventListener("click", (e) => { e.preventDefault(); openCustomerDrawer(); });
      }, 0);
    }
  }

  function openCustomerDrawer() {
    const assetId = current?.assetId || "";
    try {
      if (window.CustomerDrawer && typeof window.CustomerDrawer.openCreate === "function") {
        window.CustomerDrawer.openCreate({ linkedAssetId: assetId });
        return;
      }
    } catch { }
    try { window.dispatchEvent(new CustomEvent("WO:createOwner", { detail: { assetId } })); } catch { }
    toast("Open your 'New Customer' drawer and link to asset " + assetId);
  }

  // -------------------- Fill / Open / Close ----------------------------------
  function splitLocalDateTime(isoOrDateStr) {
    if (!isoOrDateStr) return { d: "", t: "" };
    if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrDateStr)) return { d: isoOrDateStr, t: "" };
    const dt = new Date(isoOrDateStr);
    if (isNaN(dt)) return { d: "", t: "" };
    const d = toLocalDate(dt);
    const t = toLocalTime(dt);
    return { d, t };
  }

  function fillForm(w) {
    $("wo_summary").value = w.summary || w.title || "";
    $("wo_description").value = w.description || w.notes || "";
    $("wo_assignedTo").value = w.assignedTo || w.tech || "";

    // Arrival (prefer arrivalAt timestamp; fall back to arrivalDate)
    const { d: arrD, t: arrT } = w.arrivalAt ? splitLocalDateTime(w.arrivalAt)
      : (w.arrivalDate ? splitLocalDateTime(w.arrivalDate) : { d: "", t: "" });
    $("wo_arrivalDate").value = arrD || "";
    $("wo_arrivalTime").value = arrT || "";

    // Due/Departure dates
    $("wo_dueDate").value = (w.dueDate || "").slice(0, 10);
    $("wo_departureDate").value = (w.departureDate || "").slice(0, 10);

    $("wo_mileageIn").value = (w.mileageIn ?? "");
    $("wo_mileageOut").value = (w.mileageOut ?? "");
    $("wo_status").value = w.status || "request";

    const dLR = $("wo_defaultLaborRate");
    const resolvedLR =
      (typeof w.defaultLaborRate === 'number') ? +w.defaultLaborRate :
        (typeof current?.defaultLaborRate === 'number') ? current.defaultLaborRate :
          (shopLaborRate ?? SHOP_DEFAULT_LABOR_RATE);
    current.defaultLaborRate = resolvedLR;
    if (dLR) dLR.value = resolvedLR;

    const b = w.billing || current.billing || {};
    const pct = (typeof b.taxRate === 'number') ? (b.taxRate * 100) : (shopTaxRatePct ?? 0);
    $("wo_pay_status").value = b.status || "unbilled";
    $("wo_pay_method").value = b.method || "";
    $("wo_tax_rate").value = round2(pct);
    $("wo_discount").value = (b.discount ?? 0);
    $("wo_deposit").value = (b.deposit ?? 0);

    pendingCustomerId = w.customerId || null;
    if (w.assetId) { selectAssetById(w.assetId); } else { clearAsset(); }
  }

  function setEditorData(w) {
    hydrating = true;
    const prevTab = activeTab;
    current = w || {};
    if (!current.billing) current.billing = {};
    current.items = Array.isArray(current.items) ? current.items.map((it) => normalizeItemOnLoad(it)) : [];
    $("woDrawerTitle").textContent = w?.id ? `Manage Work Order — ${w.id}` : "New Work Order";
    mountIfNeededForItems();
    fillForm(current);
    setTab(prevTab);
    refreshSavedTotalsUI();
    updateItemLinesFromModel();
    paintSignatureFromCurrent();
    dirty = false;
    showPreviewIfDirty();
    hydrating = false;
  }

  function normalizeItemOnLoad(it) {
    const clone = { ...it };
    let parts = Array.isArray(clone.parts) ? clone.parts.slice() : [];
    parts = parts.map(p => ({
      id: p.id || p.partId || genId("PRT"),
      name: p.name || p.partName || p.desc || "",
      qty: num0(p.qty ?? p.quantity ?? 0),
      unitCost: num0(p.unitCost ?? p.partUnitCost ?? 0),
      partUnitCost: num0(p.unitCost ?? p.partUnitCost ?? 0)
    }));
    if (!parts.length) {
      const q = num0(clone.partsQty);
      const u = num0(clone.partUnitCost);
      if (q > 0 || u > 0) parts = [{ id: genId("PRT"), name: clone.desc || "Part", qty: q || 1, unitCost: u || 0, partUnitCost: u || 0 }];
      else parts = [{ id: genId("PRT"), name: "", qty: 1, unitCost: 0, partUnitCost: 0 }];
    }
    clone.parts = parts;
    if (clone.laborRate == null) clone.laborRate = current?.defaultLaborRate ?? SHOP_DEFAULT_LABOR_RATE;
    if (clone.laborHours == null) clone.laborHours = 0;
    if (clone.extraCost == null) clone.extraCost = 0;
    if (clone.taxableParts == null) clone.taxableParts = true;
    if (clone.taxableLabor == null) clone.taxableLabor = false;
    clone.decision = clone.decision || "pending";
    clone.decisionNote = clone.decisionNote || "";
    return clone;
  }

  function mountIfNeededForItems() { if (!document.getElementById("wo_defaultLaborRate")) mount(); }

  function open(id, opts = {}) {
    onSavedCb = typeof opts.onSaved === "function" ? opts.onSaved : null;
    mount(); $("woDrawer").classList.add("open"); document.body.classList.add("modal-lock");
    if (!id) return openCreate(opts.assetId || null, {}, opts);
    getWO(id);
  }

  function openCreate(assetId, init = {}, opts = {}) {
    onSavedCb = typeof opts.onSaved === "function" ? opts.onSaved : null; mount(); $("woDrawer").classList.add("open"); document.body.classList.add("modal-lock");
    const now = new Date();
    const initLR = shopLaborRate ?? SHOP_DEFAULT_LABOR_RATE;
    const w = {
      id: null, assetId: assetId || null, customerId: null,
      summary: "", description: "", assignedTo: "",
      arrivalDate: toLocalDate(now), arrivalAt: now.toISOString(),
      dueDate: "", departureDate: "",
      mileageIn: null, mileageOut: null, status: "request",
      defaultLaborRate: initLR,
      items: [],
      billing: { status: "unbilled", method: "", currency: "USD", taxRate: null, discount: 0, deposit: 0, calc: { labor: 0, parts: 0, fees: 0, tax: 0, subtotal: 0, total: 0, balance: 0 } },
      history: [],
      signatures: {}
    };
    setEditorData({ ...w, ...init });
  }

  function close() { $("woDrawer")?.classList.remove("open"); document.body.classList.remove("modal-lock"); }

  async function getWO(id) {
    try {
      const res = await fetch(noStore(`${API}/workorders.php?id=${encodeURIComponent(id)}`), { cache: "no-store" });
      if (!res.ok) throw new Error("fetch " + res.status);
      const w = await res.json();
      if (!w.items) w.items = [];
      if (!w.billing) w.billing = { status: "unbilled", method: "", currency: "USD", taxRate: null, discount: 0, deposit: 0, calc: { labor: 0, parts: 0, fees: 0, tax: 0, subtotal: 0, total: 0, balance: 0 } };
      w.items = (Array.isArray(w.items) ? w.items : []).map(normalizeItemOnLoad);
      setEditorData(w);
    }
    catch (e) { console.error(e); toast("Failed to load Work Order"); close(); }
  }

  // -------------------- Work Items (accordion) --------------------------------
  function addItemRow() {
    if (!current || typeof current !== "object") {
      current = { items: [], defaultLaborRate: shopLaborRate ?? SHOP_DEFAULT_LABOR_RATE, billing: {} };
    }
    const row = {
      id: null,
      problemCode: "", desc: "",
      parts: [{ id: genId("PRT"), name: "", qty: 1, unitCost: 0, partUnitCost: 0 }],
      partsQty: 0, partUnitCost: 0,
      laborHours: 0, laborRate: (current?.defaultLaborRate ?? SHOP_DEFAULT_LABOR_RATE),
      extraCost: 0, taxableParts: true, taxableLabor: false,
      decision: "pending", decisionNote: ""
    };
    current.items = current.items || [];
    current.items.push(row);
    renderItems(current.items);
    markDirtyAndPreview();
  }

  function ensureItemPartsArray(it) {
    if (!Array.isArray(it.parts) || it.parts.length === 0) {
      it.parts = [{ id: genId("PRT"), name: "", qty: 1, unitCost: 0, partUnitCost: 0 }];
    }
  }

  function renderItems(items) {
    const stack = $("wo_items_stack"); if (!stack) return;
    stack.innerHTML = "";
    (items || []).forEach((it, idx) => {
      ensureItemPartsArray(it);
      const partsRows =
        (it.parts.length ? it.parts : [{ id: genId("PRT"), name: "", qty: 1, unitCost: 0, partUnitCost: 0 }])
          .map((p, pi) => `
        <div class="part-row" data-pindex="${pi}">
          <div>
            <label>Part Name</label>
            <input class="it_partName" value="${escapeHtml(p.name || "")}" placeholder="e.g., Brake pad set"/>
          </div>
          <div>
            <label>Qty</label>
            <input class="it_partQty" type="number" min="0" step="1" value="${num0(p.qty)}" inputmode="numeric"/>
          </div>
          <div>
            <label>$ / Unit</label>
            <input class="it_partUnitCost" type="number" min="0" step="1" value="${num0(p.unitCost)}"/>
          </div>
          <div>
            <label>Line</label>
            <div class="part_lineTotal">$0.00</div>
          </div>
          <div>
            <label>&nbsp;</label>
            <button type="button" class="part_remove" title="Remove part">🗑️</button>
          </div>
        </div>
      `).join("");

      const card = document.createElement("details");
      card.className = "item";
      card.dataset.index = String(idx);
      card.dataset.odd = String(idx % 2 ? 1 : 0);
      card.open = idx < 2;

      const header = `
        <summary>
          <div style="display:flex;align-items:center;gap:8px;min-width:0">
            <span class="pill">Item ${idx + 1}</span>
            <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(it.problemCode || it.desc || "No Code")}</strong>
          </div>
          <div class="pill" style="opacity:.85">${escapeHtml(capitalize(it.decision || "pending"))}</div>
        </summary>`;

      const body = `
        <div class="item-body">
          <div class="row two">
            <div>
              <label>Problem Code</label>
              <input class="it_problemCode" value="${escapeHtml(it.problemCode || "")}" placeholder="e.g., BRK-01"/>
            </div>
            <div>
              <label>Decision</label>
              <select class="it_decision">
                <option value="pending" ${it.decision === "pending" ? "selected" : ""}>Pending</option>
                <option value="approved" ${it.decision === "approved" ? "selected" : ""}>Approved</option>
                <option value="rejected" ${it.decision === "rejected" ? "selected" : ""}>Rejected</option>
              </select>
            </div>
          </div>

          <div class="row">
            <div>
              <label>Description</label>
              <input class="it_desc" value="${escapeHtml(it.desc || "")}" placeholder="Work description"/>
            </div>
          </div>

          <!-- Parts -->
          <div class="row">
            <div class="parts-wrap" data-item-index="${idx}">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <label style="margin:0;">Parts</label>
                <button type="button" class="part_add">+ Add Part</button>
              </div>
              ${partsRows}
            </div>
          </div>

          <div class="row three">
            <div>
              <label>Labor hrs</label>
              <input class="it_laborHours" type="number" min="0" step="0.1" value="${num0(it.laborHours)}"/>
            </div>
            <div>
              <label>Rate $/hr</label>
              <input class="it_laborRate" type="number" min="0" step="1" value="${num0(it.laborRate)}"/>
            </div>
            <div>
              <label>Fees $</label>
              <input class="it_extraCost" type="number" min="0" step="1" value="${num0(it.extraCost)}"/>
            </div>
          </div>

          <div class="row two" style="align-items:end;">
            <div class="checkrow">
              <label class="checkgroup"><input id="it_taxableParts_${idx}" class="it_taxableParts" type="checkbox" ${it.taxableParts ? "checked" : ""}/> <span>Tax Parts</span></label>
              <label class="checkgroup"><input id="it_taxableLabor_${idx}" class="it_taxableLabor" type="checkbox" ${it.taxableLabor ? "checked" : ""}/> <span>Tax Labor</span></label>
            </div>
            <div class="right">
              <label>Line Total</label>
              <div><span class="it_lineTotal">$0.00</span></div>
            </div>
          </div>

          <div class="row" style="margin-top:8px;">
            <div>
              <button type="button" class="it_remove" title="Remove">🗑️ Remove item</button>
            </div>
          </div>
        </div>
      `;

      card.innerHTML = header + body;
      stack.appendChild(card);
    });

    // Bind per-card events
    stack.querySelectorAll(".item").forEach(card => {
      const idx = parseInt(card.dataset.index, 10);

      card.addEventListener("input", () => { if (!hydrating) { readItemIntoModel(card); markDirtyAndPreview(); } });

      card.querySelector(".it_remove").addEventListener("click", (e) => {
        e.preventDefault();
        const i = parseInt(card.dataset.index, 10);
        current.items.splice(i, 1);
        renderItems(current.items);
        markDirtyAndPreview();
      });

      const addBtn = card.querySelector(".part_add");
      addBtn?.addEventListener("click", () => {
        readItemIntoModel(card);
        current.items[idx].parts.push({ id: genId("PRT"), name: "", qty: 1, unitCost: 0, partUnitCost: 0 });
        renderItems(current.items);
        markDirtyAndPreview();
      });

      card.querySelectorAll(".part_remove").forEach(btn => {
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          readItemIntoModel(card);
          const pIndex = parseInt(btn.closest(".part-row").getAttribute("data-pindex"), 10);
          if (isFinite(pIndex)) {
            current.items[idx].parts.splice(pIndex, 1);
            if (current.items[idx].parts.length === 0) current.items[idx].parts.push({ id: genId("PRT"), name: "", qty: 1, unitCost: 0, partUnitCost: 0 });
            renderItems(current.items);
            markDirtyAndPreview();
          }
        });
      });
    });

    updateItemLinesFromModel();
    showPreviewIfDirty();
  }

  function readItemIntoModel(card) {
    const idx = parseInt(card.dataset.index, 10);
    const it = current.items[idx];

    it.problemCode = (card.querySelector(".it_problemCode").value || "").trim();
    it.desc = card.querySelector(".it_desc").value || "";

    const parts = [];
    card.querySelectorAll(".part-row").forEach(row => {
      const name = row.querySelector(".it_partName")?.value?.trim() || "";
      const qty = +row.querySelector(".it_partQty")?.value || 0;
      const unitCost = +row.querySelector(".it_partUnitCost")?.value || 0;
      const id = current.items[idx].parts?.[parseInt(row.dataset.pindex, 10)]?.id || genId("PRT");
      parts.push({ id, name, qty, unitCost, partUnitCost: unitCost });
    });
    it.parts = parts.length ? parts : [{ id: genId("PRT"), name: "", qty: 1, unitCost: 0, partUnitCost: 0 }];

    it.laborHours = +card.querySelector(".it_laborHours").value || 0;
    it.laborRate = +card.querySelector(".it_laborRate").value || 0;
    it.extraCost = +card.querySelector(".it_extraCost").value || 0;
    it.taxableParts = card.querySelector(".it_taxableParts").checked;
    it.taxableLabor = card.querySelector(".it_taxableLabor").checked;
    it.decision = card.querySelector(".it_decision").value;
    it.decisionNote = it.decisionNote || "";
  }

  // -------------------- Preview + Saved Totals UI -----------------------------
  const TOTAL_KEYS = ["labor", "parts", "fees", "subtotal", "discount", "tax", "total", "deposit", "balance"];
  function markDirty() { if (!hydrating) dirty = true; }
  function markDirtyAndPreview() { if (!hydrating) { dirty = true; showPreviewIfDirty(); } }

  // Fill saved totals in the Original column only
  function refreshSavedTotalsUI() {
    const calc = getSavedCalc(current);
    const savedDiscount = Number(current?.billing?.discount || 0) || 0;
    const savedDeposit  = Number(current?.billing?.deposit  || 0) || 0;
    const paid          = Number(current?.billing?.paid     || 0) || 0;

    const subtotal = (calc.subtotal ?? calc.subTotal ?? (calc.labor + calc.parts + calc.fees - savedDiscount));
    const balance  = Math.max(0, (isFinite(calc.total) ? calc.total : 0) - savedDeposit - paid);

    writeBi("labor",    calc.labor,    0, false);
    writeBi("parts",    calc.parts,    0, false);
    writeBi("fees",     calc.fees,     0, false);
    writeBi("subtotal", subtotal,      0, false);
    writeBi("discount", savedDiscount, 0, false);
    writeBi("tax",      calc.tax,      0, false);
    writeBi("total",    calc.total,    0, false);
    writeBi("deposit",  savedDeposit,  0, false);
    writeBi("balance",  balance,       0, false);

    hidePreviews(); // ensure after-column stays hidden until a discount is applied
  }

  function updateItemLinesFromModel() {
    (current.items || []).forEach((it, i) => {
      const partsTotal = (it.parts || []).reduce((sum, p) => sum + (num0(p.qty) * num0(p.unitCost ?? p.partUnitCost)), 0);
      const lineLabor = (it.laborHours || 0) * (it.laborRate || 0);
      const lineFees = (it.extraCost || 0);
      const lineTotal = partsTotal + lineLabor + lineFees;

      const card = document.querySelector(`#wo_items_stack .item[data-index="${i}"]`);
      if (!card) return;
      const rows = card.querySelectorAll(".part-row");
      rows.forEach((row, idx) => {
        const p = it.parts[idx];
        const slot = row.querySelector(".part_lineTotal");
        if (slot && p) slot.textContent = currency(num0(p.qty) * num0(p.unitCost ?? p.partUnitCost));
      });
      const dest = card.querySelector(".it_lineTotal");
      if (dest) dest.textContent = currency(lineTotal);
    });
  }

  function differs(a, b) { return Math.abs(Number(a || 0) - Number(b || 0)) >= 0.01; }

  // Preview using server math; show "After discount" ONLY if discount > 0
  async function showPreviewIfDirty() {
    if (!dirty) { hidePreviews(); return; }

    // Sync UI → model (no math here)
    document.querySelectorAll("#wo_items_stack .item").forEach(readItemIntoModel);
    updateItemLinesFromModel();

    const taxPct = parseFloat($("wo_tax_rate").value || "0");
    const payload = {
      defaultLaborRate: (isFinite(current?.defaultLaborRate) ? Number(current.defaultLaborRate) : (shopLaborRate ?? SHOP_DEFAULT_LABOR_RATE)),
      taxRate: (isFinite(taxPct) ? taxPct : 0) / 100,
      items: (current.items || []).map(x => {
        const parts = (x.parts || []).map(p => ({
          id: p.id || genId("PRT"), name: p.name || "", qty: +p.qty || 0, unitCost: +p.unitCost || 0, partUnitCost: +p.unitCost || 0
        }));
        const hasParts = parts.some(pp => (pp.qty || pp.unitCost || pp.name));
        return {
          id: x.id || null,
          problemCode: x.problemCode || "",
          desc: x.desc || "",
          parts,
          partsQty: hasParts ? 0 : (+x.partsQty || 0),
          partUnitCost: hasParts ? 0 : (+x.partUnitCost || 0),
          laborHours: +x.laborHours || 0,
          laborRate: +x.laborRate || 0,
          extraCost: +x.extraCost || 0,
          taxableParts: !!x.taxableParts,
          taxableLabor: !!x.taxableLabor,
          decision: x.decision || "pending",
          decisionNote: x.decisionNote || "",
          deleted: !!x.deleted
        };
      }),
      billing: {
        taxRate: (isFinite(taxPct) ? taxPct : 0) / 100,
        discount: +($("wo_discount").value || 0),
        deposit:  +($("wo_deposit").value  || 0),
        paid: Number(current?.billing?.paid || 0)
      }
    };

    try {
         const res  = await fetch(noStore(`${API}/workorders.php?action=calc`), {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: buildHeaders({
          "Content-Type": "application/json",
          "Accept": "application/json",
          "X-Relia-Parts-Model": "v2"
        }),
        body: JSON.stringify(payload)
      });

      if (!res.ok) throw new Error("calc " + res.status);
      const data = await res.json();
      const calc = data?.calc || data || {};

      // Originals (pre-discount)
      const oLabor = Number(calc.categories?.labor?.original ?? calc.labor ?? 0);
      const oParts = Number(calc.categories?.parts?.original ?? calc.parts ?? 0);
      const oFees  = Number(calc.categories?.fees ?.original ?? (calc.fees ?? calc.other ?? 0));
      const oSub   = Number(calc.originalTotals?.subtotal ?? (oLabor + oParts + oFees));
      const oTax   = Number(calc.originalTotals?.tax ?? 0);
      const oTotal = Number(calc.originalTotals?.total ?? (oSub + oTax));
      const oBal   = Number(calc.originalTotals?.balance ?? 0);

      // Charged (after discount)
      const aLabor = Number(calc.categories?.labor?.charged ?? oLabor);
      const aParts = Number(calc.categories?.parts?.charged ?? oParts);
      const aFees  = Number(calc.categories?.fees ?.charged ?? oFees);
      const aSub   = Number(calc.subtotal ?? calc.subTotal ?? (aLabor + aParts + aFees));
      const aTax   = Number(calc.tax ?? 0);
      const aTotal = Number(calc.total ?? (aSub + aTax));
      const deposit = Number(calc.deposit ?? payload.billing.deposit ?? 0);
      const aBal   = Number(calc.balance ?? Math.max(0, aTotal - deposit - (payload.billing.paid || 0)));
      const disc   = Number(calc.discount ?? 0);
      const hasDisc = disc > 0.004;

      // Toggle “has-discount” on the container to show/hide the second column
      const box = $("totalsBox");
      if (box) box.classList.toggle("has-discount", hasDisc);

      // Write rows
      writeBi("labor",    oLabor,  aLabor,  hasDisc);
      writeBi("parts",    oParts,  aParts,  hasDisc);
      writeBi("fees",     oFees,   aFees,   hasDisc);
      writeBi("subtotal", oSub,    aSub,    hasDisc);
      writeBi("discount", disc,    disc,    hasDisc);
      writeBi("tax",      oTax,    aTax,    hasDisc);
      writeBi("total",    oTotal,  aTotal,  hasDisc);
      writeBi("deposit",  deposit, deposit, hasDisc);
      writeBi("balance",  oBal,    aBal,    hasDisc);

      // Savings callout (only when a discount exists)
      const savedMsg = $("youSaved");
      if (savedMsg) {
        if (hasDisc) {
          savedMsg.textContent = `You saved ${currency(Math.max(0, oTotal - aTotal))}!`;
          savedMsg.classList.remove("hidden");
        } else {
          savedMsg.textContent = "";
          savedMsg.classList.add("hidden");
        }
      }
    } catch (e) {
      console.error(e);
      hidePreviews();
    }
  }

  // Write one row: Original always, After only if shown=true
  function writeBi(key, original, after, showAfter) {
    const row = document.querySelector(`.totals .rowline[data-key="${key}"]`);
    if (!row) return;
    const elOrig = $(`sv_${key}`);
    const elAfter = $(`af_${key}`);

    if (elOrig) elOrig.textContent = currency(original);

    if (elAfter) {
      if (showAfter) {
        elAfter.textContent = currency(after);
        elAfter.style.visibility = "visible";
      } else {
        elAfter.textContent = "";
        elAfter.style.visibility = "hidden";
      }
    }

    row.classList.toggle("changed", !!showAfter && Math.abs(Number(after||0) - Number(original||0)) >= 0.01);
  }

  // Clear “After discount” column and callout; remove has-discount flag
  function hidePreviews() {
    const box = $("totalsBox");
    box && box.classList.remove("has-discount");

    TOTAL_KEYS.forEach(k => {
      const row = document.querySelector(`.totals .rowline[data-key="${k}"]`);
      row && row.classList.remove("changed");
      const af = $(`af_${k}`);
      if (af) { af.textContent = ""; af.style.visibility = "hidden"; }
    });
    const ys = $("youSaved");
    if (ys) { ys.textContent = ""; ys.classList.add("hidden"); }
  }

  function getSavedCalc(wo) {
    const c = (wo?.billing?.calc) || wo?.calc || {};
    return {
      labor: Number(c.labor || 0),
      parts: Number(c.parts || 0),
      fees: Number(c.fees || 0),
      subtotal: Number(c.subtotal ?? c.subTotal ?? 0),
      tax: Number(c.tax || 0),
      total: Number(c.total || 0)
    };
  }

  // -------------------- Save (backend computes totals) ------------------------
  async function save() {
    document.querySelectorAll("#wo_items_stack .item").forEach(readItemIntoModel);

    const taxPct = parseFloat($("wo_tax_rate").value || "0");

    // Compose arrivalAt ISO from date + time (time optional; defaults to 00:00)
    const aDate = $("wo_arrivalDate").value || "";
    const aTime = $("wo_arrivalTime").value || "";
    let arrivalAt = null;
    if (aDate) {
      const iso = new Date(`${aDate}T${(aTime || "00:00")}:00`);
      if (!isNaN(iso)) arrivalAt = iso.toISOString();
    }

    const payloadBase = {
      id: current?.id || null,

      // Identity / linking
      assetId: $("wo_assetId").value.trim() || (current?.assetId ?? null),
      customerId: $("wo_customerId").value || current?.customerId || null,

      // Summary / description / tech (+ aliases)
      summary: $("wo_summary").value.trim(),
      title: $("wo_summary").value.trim(),
      description: $("wo_description").value.trim(),
      notes: $("wo_description").value.trim(),
      assignedTo: $("wo_assignedTo").value.trim(),
      tech: $("wo_assignedTo").value.trim(),

      // Status & scheduling
      status: $("wo_status").value,
      arrivalDate: aDate,
      arrivalAt: arrivalAt,
      dueDate: $("wo_dueDate").value || "",
      departureDate: $("wo_departureDate").value || "",

      // Mileage
      mileageIn: +($("wo_mileageIn").value || "") || null,
      mileageOut: +($("wo_mileageOut").value || "") || null,

      // Rates
      defaultLaborRate: (isFinite(current?.defaultLaborRate)
        ? Number(current.defaultLaborRate)
        : (shopLaborRate ?? SHOP_DEFAULT_LABOR_RATE)),

      // Items
      items: (current.items || []).map(x => {
        const partsClean = (x.parts || []).map(p => ({
          id: p.id || genId("PRT"),
          name: p.name || "",
          qty: +p.qty || 0,
          unitCost: +p.unitCost || 0,
          partUnitCost: +p.unitCost || 0
        }));
        const hasParts = partsClean.some(pp => (pp.qty || pp.unitCost || pp.name));
        const legacyQty = hasParts ? 0 : (+x.partsQty || 0);
        const legacyCost = hasParts ? 0 : (+x.partUnitCost || 0);

        return {
          id: x.id || null,
          problemCode: x.problemCode || "",
          desc: x.desc || "",
          parts: partsClean,
          partsQty: legacyQty,
          partUnitCost: legacyCost,
          laborHours: +x.laborHours || 0,
          laborRate: +x.laborRate || 0,
          extraCost: +x.extraCost || 0,
          taxableParts: !!x.taxableParts,
          taxableLabor: !!x.taxableLabor,
          decision: x.decision || "pending",
          decisionNote: x.decisionNote || "",
          deleted: !!x.deleted
        };
      }),

      // Billing
      billing: {
        status: $("wo_pay_status").value,
        method: $("wo_pay_method").value,
        currency: (current.billing?.currency) || "USD",
        taxRate: ((isFinite(taxPct) ? taxPct : 0) / 100),
        discount: +($("wo_discount").value || 0),
        deposit: +($("wo_deposit").value || 0)
      },

      // Signature
      signatureDataUrl:
        current?.signatureDataUrl ||
        current?.signature ||
        current?.signatures?.customer?.dataUrl ||
        null,
      signatures: current?.signatures
        ? current.signatures
        : (current?.signatureDataUrl ? {
            customer: {
              dataUrl: current.signatureDataUrl,
              at: new Date().toISOString(),
              by: $("wo_sig_name")?.value || ""
            }
          } : undefined)
    };

    if (!payloadBase.summary) {
      toast("Summary is required.");
      setTab("wo");
      $("wo_summary").focus();
      return;
    }
    if (!payloadBase.assetId) {
      toast("Please select an asset.");
      setTab("wo");
      $("wo_assetSearch").focus();
      return;
    }

    const payload = JSON.parse(JSON.stringify(payloadBase));

    try {
      const isUpdate = !!current?.id;
      const url = isUpdate
        ? `${API}/workorders.php?id=${encodeURIComponent(current.id)}`
        : `${API}/workorders.php`;

      let headers = buildHeaders({
        "Content-Type": "application/json",
        "Accept": "application/json",
        "X-Relia-Parts-Model": "v2",
        "X-Relia-Recalc": "1"
      });
      if (isUpdate) headers["X-HTTP-Method-Override"] = "PATCH";

      dirty = false;
      hidePreviews();

      const res = await fetch(noStore(url), {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        credentials: "same-origin",
        cache: "no-store"
      });

      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          throw new Error("auth " + res.status);
        }
        throw new Error("save " + res.status);
      }

      const server = await res.json();
      const merged = mergeSaved(server, payload);

      toast("Work Order saved");
      const id = merged.id || current.id;
      await getWO(id);
      current = mergeSaved(current, merged);
      setEditorData(current);

      if (activeTab === "items") {
        updateItemLinesFromModel();
        refreshSavedTotalsUI();
        hidePreviews();
      } else if (activeTab === "billing") {
        refreshSavedTotalsUI();
        hidePreviews();
      } else if (activeTab === "sign") {
        paintSignatureFromCurrent();
      }

      onSavedCb && onSavedCb(merged);
    } catch (e) {
      console.error(e);
      toast("Save failed");
    }
  }


  function mergeSaved(server, sent) {
    const sv = server || {};
    const se = sent || {};
    const out = {
      ...se,
      ...sv,
      items: Array.isArray(sv.items) ? sv.items.map(normalizeItemOnLoad)
        : Array.isArray(se.items) ? se.items.map(normalizeItemOnLoad) : [],
      billing: {
        ...(se.billing || {}),
        ...(sv.billing || {}),
        calc: (sv.billing && sv.billing.calc) ? sv.billing.calc
          : (se.billing && se.billing.calc) ? se.billing.calc : undefined
      },
      summary: (sv.summary ?? sv.title ?? se.summary ?? se.title ?? ""),
      title: (sv.title ?? sv.summary ?? se.title ?? se.summary ?? ""),
      description: (sv.description ?? sv.notes ?? se.description ?? se.notes ?? ""),
      notes: (sv.notes ?? sv.description ?? se.notes ?? se.description ?? ""),
      assignedTo: (sv.assignedTo ?? sv.tech ?? se.assignedTo ?? se.tech ?? ""),
      tech: (sv.tech ?? sv.assignedTo ?? se.tech ?? se.assignedTo ?? ""),
      arrivalDate: (sv.arrivalDate ?? se.arrivalDate ?? ""),
      arrivalAt: (sv.arrivalAt ?? se.arrivalAt ?? null),
      dueDate: (sv.dueDate ?? se.dueDate ?? ""),
      departureDate: (sv.departureDate ?? se.departureDate ?? ""),
      mileageIn: (sv.mileageIn ?? se.mileageIn ?? null),
      mileageOut: (sv.mileageOut ?? se.mileageOut ?? null),
      status: (sv.status ?? se.status ?? "request"),
      defaultLaborRate: (isFinite(sv.defaultLaborRate) ? sv.defaultLaborRate
        : isFinite(se.defaultLaborRate) ? se.defaultLaborRate : (shopLaborRate ?? SHOP_DEFAULT_LABOR_RATE)),
      customerId: (sv.customerId ?? se.customerId ?? null),
      assetId: (sv.assetId ?? se.assetId ?? null),
      signatureDataUrl: (sv.signatureDataUrl ?? se.signatureDataUrl ?? null),
      signatures: (sv.signatures ?? se.signatures ?? {})
    };
    return out;
  }

  // -------------------- Utils -------------------------------------------------
  function currency(n) { return `$${(Number(n) || 0).toFixed(2)}`; }
  function num0(v) { return (v === undefined || v === null || isNaN(v)) ? 0 : Number(v); }
  function round2(v) { return Math.round(Number(v || 0) * 100) / 100; }
  function escapeHtml(s) { return String(s ?? "").replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }
  function genId(prefix = "ID") { return `${prefix}-${Math.random().toString(36).slice(2, 6)}${Date.now().toString(36).slice(-4)}`; }
  function labelFor(k) { return ({ labor: "Labor", parts: "Parts", fees: "Fees", subtotal: "Subtotal", discount: "Discount", tax: "Tax", total: "Total", deposit: "Deposit", balance: "Balance" }[k] || k); }
  function capitalize(s) { s = String(s || ""); return s.charAt(0).toUpperCase() + s.slice(1); }
  function pad2(n) { return String(n).padStart(2, "0"); }
  function toLocalDate(d) { const dt = (d instanceof Date) ? d : new Date(d); const pad = n => String(n).padStart(2, "0"); return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`; }
  function toLocalTime(d) { const dt = (d instanceof Date) ? d : new Date(d); return `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`; }

  // -------------------- Public API -------------------------------------------
  window.WO = { open, openCreate, close };

})();
