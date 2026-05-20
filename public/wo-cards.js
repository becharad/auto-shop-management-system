// /public/wo-cards.js
// Shared WO card renderer — based on the ORIGINAL workorders.html version
(function (win, doc) {
  if (win.WOCards) return; // don't redefine

  const $ = (sel, root = doc) => root.querySelector(sel);
  const $all = (sel, root = doc) => Array.from(root.querySelectorAll(sel));

  function esc(s) {
    if (s === null || s === undefined) return "";
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function val(v, d) { return (v === undefined || v === null) ? d : v; }

  function fmtUSDate(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  function money(n) {
    return "$" + (Number(n) || 0).toFixed(2);
  }

  function pillForStatus(s) {
    const key = String(s || "").toLowerCase();
    const base = "pill";
    const MAP = {
      request: base + " pill-gray",
      estimate: base + " pill-yellow",
      awaiting_approval: base + " pill-yellow",
      parts_hold: base + " pill-orange",
      in_bay: base + " pill-green",
      done: base + " pill-blue",
      paid: base + " pill-blue",
      refunded: base + " pill-red",
      writeoff: base + " pill-red"
    };
    return {
      text: key || "open",
      cls: MAP[key] || (base + " pill-gray")
    };
  }

  // fallback total logic exactly like your workorders page
  function computePartsLabor(items, wo) {
    const arr = Array.isArray(items) ? items : [];
    let parts = 0, labor = 0, fees = 0;
    for (const it of arr) {
      // parts
      const pArr = Array.isArray(it.parts) ? it.parts : [];
      for (const p of pArr) {
        const qty = Number(p.qty) || 0;
        const unit = Number(p.unitCost) || 0;
        parts += qty * unit;
      }
      // labor
      const hrs = Number(it.laborHours) || 0;
      const rate = Number(it.laborRate || (wo && wo.defaultLaborRate) || 0) || 0;
      labor += hrs * rate;
      // extra
      fees += Number(it.extraCost) || 0;
    }
    const subtotal = parts + labor + fees;
    return { parts, labor, fees, subtotal };
  }

  function computeTotals_likePrinter(w) {
    // prefer server calc, like your original page
    const calc = (w && w.calc) || (w && w.billing && w.billing.calc) || null;
    if (calc && (calc.total || calc.subtotal || calc.subTotal)) {
      const cats = calc.categories || {};
      const parts =
        Number(cats?.parts?.post ?? cats?.parts?.total ?? cats?.parts?.original ?? calc?.postDiscount?.parts ?? 0);
      const labor =
        Number(cats?.labor?.post ?? cats?.labor?.total ?? cats?.labor?.original ?? calc?.postDiscount?.labor ?? 0);
      const fees =
        Number(cats?.fees?.post ?? cats?.fees?.total ?? cats?.fees?.original ?? calc?.postDiscount?.fees ?? 0);
      const subtotal = Number(calc.subtotal ?? calc.subTotal ?? (parts + labor + fees)) || 0;
      const tax = Number(calc.tax) || 0;
      const total = Number(calc.total) || (subtotal + tax);
      return { parts, labor, fees, subtotal, tax, total };
    }
    // fallback to items
    const fromItems = computePartsLabor(w && w.items, w);
    fromItems.tax = 0;
    fromItems.total = fromItems.subtotal;
    return fromItems;
  }

  function humanize(s) {
    const t = String(s || "").replace(/[_\-]+/g, " ").replace(/\s+/g, " ").trim();
    return t ? t.toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) : "—";
  }

  function doPrint(id) {
    if (!id) return;
    // prefer the library, then your page helper
    if (win.WOPrint && typeof win.WOPrint.printById === "function") {
      win.WOPrint.printById(id);
      return;
    }
    if (typeof win.printWO === "function") {
      win.printWO(id);
    }
  }

  // host: element or selector
  // rows: array of WOs (with _assetLabel, _customerLabel)
  // opts: { columns?, onOpen?, onPrinted? }
  function render(host, rows, opts = {}) {
    // old call style: render(rows)
    if (Array.isArray(host)) {
      opts = rows || {};
      rows = host;
      host = "#woGrid";
    }

    const el = (typeof host === "string") ? $(host) : host;
    if (!el) return;

    const mode = doc.body.getAttribute("data-mode") === "phone" ? "phone" : "desktop";

// cards layout (how many cards per row)
const insideCCPanel = !!el.closest(".cc-panel");
const cardCols = (typeof opts.columns === "number")
  ? opts.columns
  : (mode === "phone" ? (insideCCPanel ? 1 : 2) : 3);

// meta layout (data *inside* the card) — ALWAYS 2 cols on phone
const metaCols = (mode === "phone") ? 2 : 4;

const metaStyle = `display:grid;grid-template-columns:repeat(${metaCols},minmax(0,1fr));gap:8px;align-items:start;`;

    el.innerHTML = "";
    if (!rows || !rows.length) {
      el.innerHTML = `<div class="muted-note">No work orders.</div>`;
      return;
    }

    for (const w of rows) {
      const pill = pillForStatus(w.status || "Open");
      const statusText = humanize(pill.text);
      const totals = computeTotals_likePrinter(w);
      const itemsArr = Array.isArray(w.items) ? w.items : [];
      const pending = itemsArr.filter(it =>
        String(val(it.decision, "pending")).toLowerCase().includes("pending")
      ).length;

      const mileage = (w.mileageIn || w.mileageOut)
        ? String(val(w.mileageIn, "")) + (w.mileageOut ? " → " + String(w.mileageOut) : "")
        : "—";

      const card = doc.createElement("article");
      card.className = "wo-card";

      card.innerHTML = `
        <div class="wo-head">
          <div style="min-width:0">
            <a href="#" class="wo-id" data-wo-link="${esc(w.id)}">${esc(w.id || "—")}</a>
            <div class="wo-sub">${esc(w._assetLabel || "—")} • ${esc(w._customerLabel || "—")}</div>
          </div>
          <div class="wo-actions" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <div class="${pill.cls}" title="Status">${esc(statusText)}</div>
            <button type="button" class="btn" data-print="${esc(w.id)}" title="Print this Work Order">Print</button>
          </div>
        </div>

        ${w.summary ? `<div class="summary" style="font-weight:600;line-height:1.3">${esc(w.summary)}</div>` : ``}

        <div class="meta" style="${metaStyle}">
          <div class="stat" style="min-width:0">
            <div class="label" style="font-weight:700;font-size:12px;color:var(--muted)">Assigned</div>
            <div class="value" style="margin-top:4px;font-weight:600;line-height:1.25;overflow-wrap:anywhere">
              ${esc(w.assignedTo || w.technician || "—")}
            </div>
          </div>
          <div class="stat" style="min-width:0">
            <div class="label" style="font-weight:700;font-size:12px;color:var(--muted)">Arrival</div>
            <div class="value" style="margin-top:4px;font-weight:600;line-height:1.25">
              ${esc(fmtUSDate(w.arrivalDate || w.checkInDate || w.createdAt))}
            </div>
          </div>
          <div class="stat" style="min-width:0">
            <div class="label" style="font-weight:700;font-size:12px;color:var(--muted)">Due</div>
            <div class="value" style="margin-top:4px;font-weight:600;line-height:1.25">
              ${esc(fmtUSDate(w.dueDate))}
            </div>
          </div>
          <div class="stat" style="min-width:0">
            <div class="label" style="font-weight:700;font-size:12px;color:var(--muted)">Mileage (In/Out)</div>
            <div class="value" style="margin-top:4px;font-weight:600;line-height:1.25;overflow-wrap:anywhere">
              ${esc(mileage)}
            </div>
          </div>
          <div class="stat" style="min-width:0">
            <div class="label" style="font-weight:700;font-size:12px;color:var(--muted)">Parts</div>
            <div class="value" style="margin-top:4px;font-weight:600;line-height:1.25">
              ${money(totals.parts)}
            </div>
          </div>
          <div class="stat" style="min-width:0">
            <div class="label" style="font-weight:700;font-size:12px;color:var(--muted)">Labor</div>
            <div class="value" style="margin-top:4px;font-weight:600;line-height:1.25">
              ${money(totals.labor)}
            </div>
          </div>
          <div class="stat" style="min-width:0">
            <div class="label" style="font-weight:700;font-size:12px;color:var(--muted)">Total</div>
            <div class="value" style="margin-top:4px;font-weight:600;line-height:1.25">
              ${money(totals.total)}
            </div>
          </div>
          <div class="stat" style="min-width:0">
            <div class="label" style="font-weight:700;font-size:12px;color:var(--muted)">Items</div>
            <div class="value" style="margin-top:4px;font-weight:600;line-height:1.25">
              ${String(itemsArr.length) + (pending ? ` (${pending} pending)` : ``)}
            </div>
          </div>
        </div>
      `;

      el.appendChild(card);
    }

    // wiring
    $all("[data-wo-link]", el).forEach(a => {
      a.addEventListener("click", ev => {
        ev.preventDefault();
        const id = a.getAttribute("data-wo-link");
        if (opts.onOpen) {
          opts.onOpen(id);
          return;
        }
        if (win.WO && typeof win.WO.open === "function") {
          win.WO.open(String(id), { onSaved: () => { if (typeof win.refresh === "function") win.refresh(); } });
        }
      });
    });

    $all("[data-print]", el).forEach(btn => {
      btn.addEventListener("click", ev => {
        ev.preventDefault();
        const id = btn.getAttribute("data-print");
        doPrint(id);
        if (opts.onPrint) opts.onPrint(id);
      });
    });
  }

  win.WOCards = { render };

})(window, document);
