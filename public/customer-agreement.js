// /public/customer-agreement.js
(function () {
  const API = "/api";
  const esc = (s) => (s == null ? "" : String(s));

  // --- one-time guard styles: keep agreement modal above everything and block drawer clicks while open
  function ensureZGuard() {
    if (document.getElementById("agreement-modal-guard")) return;
    const css = document.createElement("style");
    css.id = "agreement-modal-guard";
    css.textContent = `
      /* Hard top layer for agreement modal; also allow clicks to reach it */
      #agreementModal { z-index: 2147483647 !important; pointer-events: auto !important; }
      #agreementModal .panel { z-index: 1; }
      #agreementModal .scrim { z-index: 0; }

      body.rp-agreement-open .drawer,
      body.rp-agreement-open .drawer * {
        pointer-events: none !important;
      }
      body.rp-agreement-open .scrim,
      body.rp-agreement-open #agreementModal,
      body.rp-agreement-open #agreementModal * {
        pointer-events: auto !important;
      }
    `;
    document.head.appendChild(css);
  }

  function byId(id) { return document.getElementById(id); }

  // ----------------- helpers for assets -----------------
  function customerIdOf(c) {
    return c?.id || c?.customerId || c?.code || c?.customer_id || "";
  }

  async function fetchCustomer(customerId) {
    const cid = String(customerId || "").trim();
    if (!cid) return null;
    const r = await fetch(`${API}/customers.php?action=get&id=${encodeURIComponent(cid)}&t=${Date.now()}`, {
      credentials: "same-origin", cache: "no-store"
    });
    if (!r.ok) return null;
    return await r.json();
  }

  async function fetchAssetsForCustomer(customerId) {
    const cid = String(customerId || "").trim();
    if (!cid) return [];

    const belongsToCustomer = (a) => {
      const bucket = [];
      const push = (v) => {
        if (v == null) return;
        if (Array.isArray(v)) bucket.push(...v);
        else bucket.push(v);
      };

      // New schema (MySQL): link arrays
      push(a.linkedCustomerIds);
      push(a.owners);
      push(a.customerIds);

      // Legacy fallbacks
      push(a.customerId);
      push(a.customer_id);

      const norm = bucket.map((x) => String(x || "").trim());
      return norm.includes(cid);
    };

    try {
      const r = await fetch(`${API}/assets.php?action=list&t=${Date.now()}`, {
        credentials: "same-origin", cache: "no-store"
      });
      const j = r.ok ? await r.json() : null;
      const items = j?.items || j || [];
      return items.filter(belongsToCustomer);
    } catch {
      return [];
    }
  }

  // ----------------- modal scaffold -----------------
  function ensureModal() {
    if (document.getElementById("agreementModal")) return;
    ensureZGuard();

    const wrap = document.createElement("div");
    wrap.innerHTML = `
      <div id="agreementModal" class="modal" style="display:none;">
        <div class="scrim" data-close></div>
        <section class="panel" role="dialog" aria-modal="true"
          style="max-width:720px;width:calc(100vw - 24px);border-radius:16px;overflow:hidden;background:var(--panel);color:var(--text);">
          <header style="display:flex;justify-content:space-between;align-items:center;padding:12px 14px;border-bottom:1px solid var(--hairline,#e2e8f0);">
            <div style="font-weight:800;">Send Agreement</div>
            <button id="agrClose" class="btn btn-ghost" type="button" aria-label="Close">✕</button>
          </header>

          <div style="padding:12px 14px;display:grid;gap:10px;">
            <div>
              <label>Customer</label>
              <div style="display:flex;gap:8px;align-items:center;">
                <input id="agrCustomerName" placeholder="Search / select customer…" style="flex:1;" autocomplete="off">
                <input id="agrCustomerId" style="width:120px;" placeholder="CID" readonly>
                <button id="agrPickCustomer" class="btn" type="button">Pick</button>
              </div>
              <div id="agrCustomerPicker"
                   style="display:none;margin-top:8px;padding:8px;border:1px solid var(--hairline,#e2e8f0);
                          border-radius:10px;background:var(--panel-2,rgba(0,0,0,.04));">
                <input id="agrCustomerSearch" placeholder="Type to search customers…" style="width:100%;margin-bottom:6px;">
                <div id="agrCustomerResults" class="list" style="max-height:180px;overflow:auto;"></div>
              </div>
            </div>

            <div>
              <label>Vehicle</label>
              <select id="agrVehicle" disabled></select>
              <div id="agrVehicleMeta" class="muted" style="font-size:11px;margin-top:4px;"></div>
            </div>

            <div>
              <label>Email</label>
              <input id="agrTarget" placeholder="customer@example.com">
            </div>

            <div>
              <label>Agreement Type</label>
              <select id="agrType">
                <option value="repair">Repair Agreement</option>
                <option value="direction_to_pay">Direction to Pay</option>
              </select>
            </div>

            <!-- NEW: Claim / Estimate (optional for Repair Agreement) -->
            <div id="agrNumbersWrap" style="display:none;">
              <div class="grid-2" style="gap:10px;">
                <div>
                  <label>Estimate # <span class="muted" style="font-weight:400">(optional)</span></label>
                  <input id="agrEstimateNo" placeholder="e.g., EST-12345">
                </div>
                <div>
                  <label>Claim # <span class="muted" style="font-weight:400">(optional)</span></label>
                  <input id="agrClaimNo" placeholder="e.g., CLAIM-9876">
                </div>
              </div>
              <div class="muted" style="font-size:11px;margin-top:4px;">
                These will show on the agreement and dashboard.
              </div>
            </div>

            <div id="agrRequireAckWrap" style="display:none;margin-top:6px;">
              <label class="check-row">
                <input id="agrRequireEstimateAck" type="checkbox">
                <span>Require written estimate acknowledgment + second signature</span>
              </label>
              <div class="muted" style="font-size:11px;margin-top:4px;">
                Customer will see an extra checkbox and signature line: “I ACKNOWLEDGE THAT I RECEIVED A WRITTEN ESTIMATE REPAIR”.
              </div>
            </div>

            <p class="muted" style="font-size:12px;">
              On send, we’ll create a request with snapshots of the customer and (optionally) the selected vehicle,
              and freeze the current agreement language.
            </p>
          </div>

          <div style="padding:12px 14px;border-top:1px solid var(--hairline,#e2e8f0);display:flex;gap:8px;">
            <button id="agrSend" class="btn btn-primary" type="button">Send</button>
            <button id="agrCopy" class="btn" type="button">Copy Link</button>
          </div>
        </section>
      </div>
    `;
    document.body.appendChild(wrap.firstElementChild);
  }

  function closeModal() {
    const dlg = byId("agreementModal");
    if (!dlg) return;
    dlg.style.display = "none";
    document.body.classList.remove("rp-modal-lock");
    document.body.classList.remove("rp-agreement-open");
    if (dlg._close) dlg._close();
  }

  // ---------------- customer picker ----------------
  function showPicker(show) {
    const p = byId("agrCustomerPicker");
    if (!p) return;
    p.style.display = show ? "block" : "none";
  }

  async function getCustomerList() {
    const r = await fetch(`${API}/customers.php?action=list&t=${Date.now()}`, {
      credentials: "same-origin", cache: "no-store"
    });
    const j = r.ok ? await r.json() : null;
    return j?.items || j || [];
  }

  function renderCustomerResults(list, onPick) {
    const box = byId("agrCustomerResults");
    if (!box) return;
    box.innerHTML = list.map(c => {
      const id = esc(customerIdOf(c));
      const nm = esc(c.name || (c.first_name + " " + c.last_name).trim() || id);
      const em = esc(c.email || "");
      const ph = esc(c.phone || c.mobile || "");
      return `
        <div class="row" style="padding:6px;border-radius:8px;align-items:center;">
          <div style="flex:1;">
            <div style="font-weight:700;">${nm}</div>
            <div class="muted" style="font-size:11px;">${id} ${em ? "• " + em : ""} ${ph ? "• " + ph : ""}</div>
          </div>
          <button class="btn" type="button" data-pick-btn="${id}">Pick</button>
        </div>
      `;
    }).join("");

    box.querySelectorAll("button[data-pick-btn]").forEach((b) => {
      b.onclick = () => {
        const id = b.getAttribute("data-pick-btn");
        const c = list.find((x) => String(customerIdOf(x)) === String(id));
        if (c) onPick(c);
      };
    });
  }

  // ---------------- modal open ----------------
  async function openForCustomer(customerId) {
    ensureModal();
    const dlg = byId("agreementModal");

    try { document.body.appendChild(dlg); } catch {}
    dlg.style.display = "block";
    document.body.classList.add("rp-modal-lock");
    document.body.classList.add("rp-agreement-open");

    const nameEl  = byId("agrCustomerName");
    const idEl    = byId("agrCustomerId");
    const pickBtn = byId("agrPickCustomer");
    const hintEl  = byId("agrVehicleMeta");
    const searchEl = byId("agrCustomerSearch");
    const results  = byId("agrCustomerResults");

    const vehSel  = byId("agrVehicle");
    const meta    = byId("agrVehicleMeta");
    const target  = byId("agrTarget");
    const typeEl  = byId("agrType");
    const sendBtn = byId("agrSend");
    const copyBtn = byId("agrCopy");

    // NEW: claim / estimate + extra-ack UI refs
    const numbersWrap   = byId("agrNumbersWrap");
    const estimateEl    = byId("agrEstimateNo");
    const claimEl       = byId("agrClaimNo");
    const requireAckWrap = byId("agrRequireAckWrap");
    const requireAckEl   = byId("agrRequireEstimateAck");

    let c = null;
    let selectedId = null;

    function setHint(msg) {
      if (hintEl) hintEl.textContent = msg || "";
    }

    async function loadVehiclesForCustomer(cid) {
      vehSel.innerHTML = "";
      meta.textContent = "";

      if (!cid) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "— Select customer first —";
        vehSel.appendChild(opt);
        vehSel.disabled = true;
        meta.textContent = "Select a customer to load linked vehicles.";
        return;
      }

      const assets = await fetchAssetsForCustomer(cid);
      if (assets.length) {
        vehSel.disabled = false;
        assets.forEach((a, idx) => {
          const id = a.id || a.assetId || a.code || "";
          const label = [a.year || a.modelYear || "", a.make || a.brand || "", a.model || a.body || ""]
            .filter(Boolean).join(" ") || a.name || id;
          const opt = document.createElement("option");
          opt.value = id;
          opt.textContent = label;
          opt.dataset.asset = JSON.stringify(a);
          vehSel.appendChild(opt);
        });
        const nil = document.createElement("option");
        nil.value = "";
        nil.textContent = "No vehicle / general";
        vehSel.appendChild(nil);
        setHint(`${assets.length} linked vehicle(s) loaded.`);
      } else {
        vehSel.disabled = true;
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "— No linked vehicles —";
        vehSel.appendChild(opt);
        setHint("No linked vehicles for this customer.");
      }
    }

    function applyCustomerSelection(customer) {
      c = customer;
      if (!c) {
        selectedId = null;
        nameEl.value = "";
        idEl.value = "";
        target.value = "";
        loadVehiclesForCustomer("");
        return;
      }

      selectedId = customerIdOf(c);
      nameEl.value = c.name || (c.first_name + " " + c.last_name).trim() || selectedId;
      idEl.value = selectedId;
      target.value = c.email || "";
      loadVehiclesForCustomer(selectedId);
    }

    // picker open
    pickBtn.onclick = async () => {
      showPicker(true);
      const list = await getCustomerList();
      renderCustomerResults(list, (picked) => {
        applyCustomerSelection(picked);
        showPicker(false);
      });
    };

    // live filter inside picker
    searchEl.oninput = async () => {
      const q = searchEl.value.trim().toLowerCase();
      const list = await getCustomerList();
      const filtered = !q ? list : list.filter(x => {
        const id = esc(customerIdOf(x)).toLowerCase();
        const nm = esc(x.name || (x.first_name + " " + x.last_name)).toLowerCase();
        const em = esc(x.email).toLowerCase();
        return id.includes(q) || nm.includes(q) || em.includes(q);
      });
      renderCustomerResults(filtered, (picked) => {
        applyCustomerSelection(picked);
        showPicker(false);
      });
    };

    nameEl.onfocus = () => showPicker(true);
    nameEl.oninput = () => { if (!nameEl.readOnly) idEl.value = ""; };

    // NEW: show/hide claim/estimate and extra-ack options based on type
    function syncNumbersUi() {
      const t = typeEl.value;
      const isRepair = (t === "repair");
      if (numbersWrap) numbersWrap.style.display = isRepair ? "block" : "none";
      if (requireAckWrap) requireAckWrap.style.display = isRepair ? "block" : "none";
      if (!isRepair) {
        if (estimateEl) estimateEl.value = "";
        if (claimEl) claimEl.value = "";
        if (requireAckEl) requireAckEl.checked = false;
      }
    }
    typeEl.onchange = syncNumbersUi;

    // -------- initial open behavior --------
    if (customerId) {
      try {
        c = await fetchCustomer(customerId);
      } catch {}
      if (c) applyCustomerSelection(c);
      else applyCustomerSelection(null);
    } else {
      applyCustomerSelection(null);
      showPicker(true);
      refreshCustomerPicker();
    }

    async function refreshCustomerPicker() {
      const list = await getCustomerList();
      renderCustomerResults(list, (picked) => {
        applyCustomerSelection(picked);
        showPicker(false);
      });
    }
    if (!customerId) refreshCustomerPicker();

    // make sure claim UI is correct on open
    syncNumbersUi();

    // -------- send behavior --------
    sendBtn.onclick = async () => {
      const email = target.value.trim();
      if (!email) { alert("Please enter an email."); return; }

      const typeVal = typeEl.value;
      const estimateNo = (estimateEl?.value || "").trim();
      const claimNo = (claimEl?.value || "").trim();
      const requireEstimateAck = !!(requireAckEl && requireAckEl.checked);

      // Claim # and Estimate # are optional for Repair Agreements.

      let vehicle = null;
      const opt = vehSel.selectedOptions[0];
      if (opt && opt.dataset.asset) {
        const a = JSON.parse(opt.dataset.asset);
        vehicle = {
          id: a.id || a.assetId || a.code || null,
          assetId: a.id || a.assetId || a.code || null,
          name: [a.year||a.modelYear||"", a.make||a.brand||"", a.model||a.body||""].filter(Boolean).join(" ") || a.name || null,
          plate: a.plate || a.license || a.licensePlate || "",
          vin: a.vin || "",
          year: a.year || a.modelYear || "",
          make: a.make || a.brand || "",
          model: a.model || a.body || "",
          color: a.color || "",
          mileage: a.mileage || a.odometer || ""
        };
      }

      const fullName = nameEl.value.trim();
      if (!fullName) { alert("Please enter or select a customer name."); return; }

      const customerSnapshot = {
        id: idEl.value || null,
        customerId: idEl.value || null,
        name: fullName,
        firstName: fullName.split(" ").slice(0, -1).join(" ") || fullName,
        lastName: fullName.split(" ").slice(-1).join(" ") || "",
        email,
        phone: c?.mobile || c?.phone || "",
        mobile: c?.mobile || "",
        address: c?.address || null,
        claimNumber: claimNo || null,
        estimateNumber: estimateNo || null,
        requireEstimateAck: requireEstimateAck || false
      };

      const body = {
        action: "send",
        type: typeVal,
        target: email,
        customerName: fullName,
        customerEmail: email,
        customerPhone: c?.mobile || c?.phone || "",
        customerAddress: Array.isArray(c?.address) ? c.address.join(", ") : "",
        customer: customerSnapshot,
        customerSnapshot,
        vehicle,
        theme: "light",

        // NEW: pass claim/estimate to backend
        claimNumber: claimNo || null,
        estimateNumber: estimateNo || null,
        requireEstimateAck: requireEstimateAck || false,
      };

      const res = await fetch("/api/agreements.php", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type":"application/json" },
        body: JSON.stringify(body)
      });
      const ag = await res.json().catch(() => null);
      if (!res.ok || !ag) { alert("Send failed"); return; }

      const token = ag.linkToken || ag.token || ag.link_token;
      const shareUrl = `${location.origin}/public/agreement.html?token=${encodeURIComponent(token)}`;

      alert("Agreement sent. Copying link to clipboard.");
      try { await navigator.clipboard.writeText(shareUrl); } catch {}

      closeModal();
      return shareUrl;
    };

    copyBtn.onclick = async () => {
      const email = target.value.trim() || "";
      const typeVal = typeEl.value;

      const estimateNo = (estimateEl?.value || "").trim();
      const claimNo = (claimEl?.value || "").trim();
      const requireEstimateAck = !!(requireAckEl && requireAckEl.checked);

      let vehicle = null;
      const opt = vehSel.selectedOptions[0];
      if (opt && opt.dataset.asset) {
        const a = JSON.parse(opt.dataset.asset);
        vehicle = {
          id: a.id || a.assetId || a.code || null,
          assetId: a.id || a.assetId || a.code || null,
          name: [a.year||a.modelYear||"", a.make||a.brand||"", a.model||a.body||""].filter(Boolean).join(" ") || a.name || null,
          plate: a.plate || a.license || a.licensePlate || "",
          vin: a.vin || "",
          year: a.year || a.modelYear || "",
          make: a.make || a.brand || "",
          model: a.model || a.body || "",
          color: a.color || "",
          mileage: a.mileage || a.odometer || ""
        };
      }

      const fullName = nameEl.value.trim();
      if (!fullName) { alert("Please enter or select a customer name."); return; }

      const customerSnapshot = {
        id: idEl.value || null,
        customerId: idEl.value || null,
        name: fullName,
        firstName: fullName.split(" ").slice(0, -1).join(" ") || fullName,
        lastName: fullName.split(" ").slice(-1).join(" ") || "",
        email,
        phone: c?.mobile || c?.phone || "",
        mobile: c?.mobile || "",
        address: c?.address || null,
        claimNumber: claimNo || null,
        estimateNumber: estimateNo || null,
        requireEstimateAck: requireEstimateAck || false
      };

      const body = {
        action: "send",
        type: typeVal,
        target: email || null,
        customerName: fullName,
        customerEmail: email || null,
        customerPhone: c?.mobile || c?.phone || "",
        customerAddress: Array.isArray(c?.address) ? c.address.join(", ") : "",
        customer: customerSnapshot,
        customerSnapshot,
        vehicle,
        theme: "light",
        claimNumber: claimNo || null,
        estimateNumber: estimateNo || null,
        requireEstimateAck: requireEstimateAck || false,
      };

      const res = await fetch("/api/agreements.php", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type":"application/json" },
        body: JSON.stringify(body)
      });
      const ag = await res.json().catch(() => null);
      if (!res.ok || !ag) { alert("Create failed"); return; }

      const token = ag.linkToken || ag.token || ag.link_token;
      const shareUrl = `${location.origin}/public/agreement.html?token=${encodeURIComponent(token)}`;

      try { await navigator.clipboard.writeText(shareUrl); alert("Link copied."); }
      catch { prompt("Copy link:", shareUrl); }

      closeModal();
    };

    // close wiring
    const close = () => closeModal();
    const onKey = (e) => { if (e.key === "Escape") close(); };

    dlg.querySelector("[data-close]").onclick = close;
    byId("agrClose").onclick = close;
    dlg._close = close;
    document.addEventListener("keydown", onKey, { once:true });
  }

  // public hook
  window.openAgreementModalForCustomer = openForCustomer;
})();
