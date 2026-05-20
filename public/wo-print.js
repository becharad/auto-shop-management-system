/*!
 * ReliaPro — Work Order Print Component (COMMON)
 * File: /public/wo-print.js
 * Last Revised: 2025-10-21
 * Notes:
 *  - Aligns identity header markup/styles with Index (#printable): id-grid / id-block / kvs kv / summary-grid / muted.
 *  - Totals section uses the same wrapper: <section class="totals"><div class="table"><table>…</table></div></section>
 *  - Signature classes match Index: .sig-line and .sig-label.
 *  - Authorization & Terms now renders from shop.invoiceFooter (shop.json).
 */
(function (root) {
const cfg = {
  apiBase: "/api",
  printCssHref: "/public/print.css",
  shop: null,
  // how to open the printable doc:
  // "iframe" -> old behavior
  // "window" -> new, more stable on mobile / Edge / Safari
  // "auto"   -> try iframe, fallback to window
  printTarget: "auto",
};

  // -------------------------------- utils --------------------------------
  const money = (n) => "$" + Number(n || 0).toFixed(2);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
  })[c]);
  const join = (arr, sep=" • ") => (arr || []).filter(Boolean).join(sep);
  const noStore = (url) => url + (url.includes("?") ? "&" : "?") + "_ts=" + Date.now();
  const baseHref = (document.querySelector("base")?.href || (location.origin + "/public/")).replace(/\/+$/, "/");

// REPLACE the whole fetchJSON with this version
function currentCsrf() {
  return (
    (window.AUTH && window.AUTH.csrf) ||
    (window.TOPBAR_AUTH && window.TOPBAR_AUTH.csrf) ||
    (window.__AUTH__ && window.__AUTH__.csrf) ||
    localStorage.getItem("rp_csrf") ||
    null
  );
}
async function fetchJSON(url, method = "GET", body = null) {
  const headers = {};
  const csrf = currentCsrf();
  if (csrf) headers["X-CSRF"] = csrf;
  if (body != null) headers["Content-Type"] = "application/json";

  const res = await fetch(noStore(url), {
    method,
    headers,
    body: body != null ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  }).catch(() => null);

  if (!res || !res.ok) throw new Error(`HTTP ${res?.status || 0}`);
  return res.json();
}


  // Strip embedded debug tokens from descriptions
  function stripDebugTokens(s) {
    if (s == null) return "";
    return String(s)
      .replace(/\[__RP_PARTS_B64__][A-Za-z0-9+/=\r\n-]+/g, "")
      .replace(/__RP_PARTS_B64__:[A-Za-z0-9+/=\r\n-]+/g, "")
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  // Parse base64 parts payload embedded in description (Index convention)
  function parsePartsFromDesc(desc) {
    const m = String(desc || "").match(/\[__RP_PARTS_B64__]([A-Za-z0-9+/=]+)/);
    if (!m) return [];
    try {
      const decoded = atob(m[1]);
      const obj = JSON.parse(decoded);
      const arr = Array.isArray(obj?.parts) ? obj.parts : [];
      return arr.map((p) => {
        const qty = Number(p.qty ?? p.quantity ?? 0);
        const rate = Number(p.unitCost ?? p.price ?? 0);
        const name = stripDebugTokens(p.name || p.sku || "Part");
        return { type: "Part", desc: name, qty, rate, amt: qty * rate };
      });
    } catch { return []; }
  }

  // -------------------------------- items -> lines --------------------------------
  function buildItemBlockData(item, idx) {
    const pc = stripDebugTokens(item.problemCode ?? "") || "—";
    const desc = stripDebugTokens(item.desc ?? "") || "—";
    const decision = String(item.decision || "pending").toLowerCase();
    const pillClass = decision.includes("reject") ? "rejected"
                    : decision.includes("approve") ? "approved"
                    : "pending";

    // Parts
    let partLines = parsePartsFromDesc(item.desc);
    if (!partLines.length && Array.isArray(item.parts) && item.parts.length) {
      partLines = item.parts.map((p) => {
        const qty = Number(p.qty || 0);
        const rate = Number((p.unitCost ?? p.partUnitCost) || 0);
        const name = stripDebugTokens(p.name || p.sku || "Part");
        return { type: "Part", desc: name, qty, rate, amt: qty * rate };
      });
    }
    if (!partLines.length) {
      const qty = Number(item.partsQty || 0) || (Number(item.partUnitCost) > 0 ? 1 : 0);
      const rate = Number(item.partUnitCost || 0);
      if (qty > 0 || rate > 0) partLines = [{ type: "Part", desc: "Parts", qty, rate, amt: qty * rate }];
    }

    // Labor
    const lh = Number(item.laborHours || 0);
    const lr = Number(item.laborRate || 0);
    const labor = (lh > 0 || lr > 0)
      ? [{ type: "Labor", desc: `Labor — ${lh} hr @ ${money(lr)}/hr`, qty: lh, rate: lr, amt: lh * lr }]
      : [];

    // Fees/extra
    const extra = Number(item.extraCost || 0);
    const fees = extra > 0 ? [{ type: "Fee", desc: "Additional Charges", qty: 1, rate: extra, amt: extra }] : [];

    const lines = [...partLines, ...labor, ...fees];
    const subtotal = lines.reduce((s, x) => s + Number(x.amt || 0), 0);

    return {
      idx, pillClass, pc, desc, lines, subtotal,
      partsSum: partLines.reduce((s, x) => s + Number(x.amt || 0), 0),
      laborSum: labor.reduce((s, x) => s + Number(x.amt || 0), 0),
      feesSum: fees.reduce((s, x) => s + Number(x.amt || 0), 0),
      taxableParts: item.taxableParts !== false,
      taxableLabor: !!item.taxableLabor,
    };
  }

  function renderItemBlockHTML(block) {
    return `
      <section class="item">
        <div class="item-head">
          <div class="item-title">Work Item ${block.idx}: ${esc(block.pc)}</div>
          <div class="pill ${block.pillClass}">${esc(block.pillClass[0].toUpperCase() + block.pillClass.slice(1))}</div>
          <div class="item-desc">${esc(block.desc)}</div>
        </div>
        <table class="lines">
          <thead>
            <tr>
              <th style="width:12ch">Type</th>
              <th>Description</th>
              <th class="right" style="width:7ch">Qty</th>
              <th class="right" style="width:11ch">Rate/Unit</th>
              <th class="right" style="width:11ch">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${block.lines.map(l => `
              <tr>
                <td>${esc(l.type)}</td>
                <td>${esc(stripDebugTokens(l.desc))}</td>
                <td class="right">${Number(l.qty || 0).toFixed(2).replace(/\.00$/, "")}</td>
                <td class="right">${money(l.rate || 0)}</td>
                <td class="right">${money(l.amt || 0)}</td>
              </tr>
            `).join("")}
          </tbody>
          <tfoot>
            <tr>
              <td colspan="4" class="right" style="font-weight:700">Item Subtotal</td>
              <td class="right" style="font-weight:700">${money(block.subtotal)}</td>
            </tr>
          </tfoot>
        </table>
      </section>
    `;
  }

  function normalizedTaxRate(wo, shop) {
    let r = (typeof shop?.taxRate === "number" ? shop.taxRate : (wo?.taxRate ?? wo?.billing?.taxRate ?? 0));
    r = Number(r) || 0;
    return r > 1 ? r / 100 : (r < 0 ? 0 : r);
  }

  // ---------- Terms from shop.invoiceFooter (styled like Index) ----------
  function buildTermsHTML(shop) {
    const raw = String(shop?.invoiceFooter || "").trim();
    if (!raw) {
      // Fallback: retain legacy static text (Index style)
      return `
        <div class="h3" style="margin:4px 0">Authorization & Terms</div>
        <p class="small">
          I authorize the above inspection/diagnosis/repairs, including road testing. You may
          operate the vehicle for testing, inspection, or delivery. I grant a mechanic’s lien on the vehicle to secure
          the amount of repairs, storage, and supplies. Estimates include parts and labor; taxes, shop supplies, and
          disposal fees may be additional. Parts may be new, OEM, remanufactured, or used as permitted unless otherwise
          noted. Customer-supplied parts carry no warranty.
        </p>
        <ul class="small">
          <li><strong>Limited Warranty:</strong> Parts and labor are covered per shop policy unless otherwise stated on this order.</li>
          <li><strong>Exclusions:</strong> Wear items and consequential/incidental damages are not covered.</li>
          <li><strong>Liability:</strong> Not responsible for loss or damage to vehicles or articles due to fire, theft, or causes beyond our control.</li>
        </ul>
        <p class="small" style="margin-top:4px;">
          By signing, I acknowledge the above terms and authorize the work described herein and any reasonable
          supplemental charges necessary to complete the repairs after notification.
        </p>
        <div class="sig-line"></div>
        <div class="sig-label">Customer Signature</div>
      `;
    }

    // Parse invoiceFooter: create an intro paragraph, optional bullets for well-known headings, and an outro.
    const lines = raw.replace(/\r\n/g, "\n").split("\n");
    const headingRE = /^(Limited Warranty|Exclusions|Liability):\s*(.*)$/i;
    const paras = [];
    let bullets = [];
    let buffer = [];

    function flushPara() {
      const text = buffer.join(" ").replace(/\s+/g, " ").trim();
      if (text) paras.push(text);
      buffer = [];
    }

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].trim();
      if (!l) { flushPara(); continue; }
      const m = l.match(headingRE);
      if (m) {
        flushPara();
        const title = m[1];
        let rest = m[2] || "";
        // Pull any subsequent non-blank lines that belong to this bullet (until next heading or blank).
        let j = i + 1;
        const extra = [];
        while (j < lines.length) {
          const n = lines[j].trim();
          if (!n) break;
          if (headingRE.test(n)) break;
          extra.push(n);
          j++;
        }
        if (extra.length) rest += " " + extra.join(" ");
        bullets.push({ title, body: rest.replace(/\s+/g, " ").trim() });
        i = j - 1;
      } else {
        buffer.push(l);
      }
    }
    flushPara();

    const intro = paras.shift() || "";
    const outro = paras.join(" ");

    const bulletsHTML = bullets.length
      ? `<ul class="small">` + bullets.map(b =>
          `<li><strong>${esc(b.title)}:</strong> ${esc(b.body)}</li>`
        ).join("") + `</ul>`
      : "";

    return `
      <div class="h3" style="margin:4px 0">Authorization & Terms</div>
      ${intro ? `<p class="small">${esc(intro)}</p>` : ""}
      ${bulletsHTML}
      ${outro ? `<p class="small" style="margin-top:4px;">${esc(outro)}</p>` : ""}
      <div class="sig-line"></div>
      <div class="sig-label">Customer Signature</div>
    `;
  }

  // ----------------------------- page HTML ------------------------------
function buildSignatureBlockHTML(wo) {
  const sig = wo?.signatures?.customer || {};
  const img =
    wo?.signatureDataUrl ||
    wo?.signatureUrl ||
    sig.path ||
    "";
  const name =
    sig.by ||
    wo?.signatureBy ||
    wo?.signerName ||
    "";
  const atRaw =
    sig.at ||
    wo?.signedAt ||
    wo?.updatedAt ||
    "";
  let atTxt = "";
  if (atRaw) {
    try {
      atTxt = new Date(atRaw).toLocaleDateString("en-US");
    } catch (_) {
      atTxt = atRaw;
    }
  }

  // if we have nothing, tell caller there is no real signature
  if (!img && !name) {
    return { html: "", has: false };
  }

  const labelParts = [];
  if (name) labelParts.push(esc(name));
  if (atTxt) labelParts.push("signed on " + esc(atTxt));
  const label = labelParts.length ? labelParts.join(" — ") : "Customer Signature";

  const html = `
    <div class="sig-block sig-real" style="margin-bottom:10px;">
      ${img ? `<div class="sig-img-wrap" style="margin-bottom:4px;"><img src="${esc(img)}" alt="Customer signature" style="max-height:50px;max-width:100%;object-fit:contain;"></div>` : ""}
      <div class="sig-label" style="font-size:0.8rem;opacity:0.8;">${label}</div>
    </div>
  `;
  return { html, has: true };
}

function renderHTML({ workOrder = {}, shop = {}, options = {} }) {
  const wo = workOrder || {};
  const s  = shop || {};
  const fmtDate = (d) => {
    try { return new Date(d || Date.now()).toLocaleDateString("en-US"); }
    catch { return new Date().toLocaleDateString("en-US"); }
  };

   // Vehicle (robust fallbacks incl. legacy snapshot fields)
  const v = wo?.vehicle || {};
  const vehicleName =
    v.name ||
    wo?.vehicleLabel ||
    wo?.assetName ||
    [v.year || v.modelYear || wo?.assetYear || wo?.year || wo?.modelYear,
     v.make || wo?.assetMake || wo?.make,
     v.model || wo?.assetModel || wo?.model,
     v.trim || wo?.assetTrim || wo?.trim || wo?.submodel]
      .filter(Boolean).join(" ")
    || "Vehicle";

  const vehVIN =
    v.vin ||
    wo?.assetVIN || wo?.assetVin ||
    wo?.vin || wo?.VIN ||
    "—";

  const plate =
    [v.plate || v.license || wo?.assetPlate || wo?.plate || wo?.license || wo?.licensePlate,
     v.plateState || v.licenseState || wo?.assetPlateState || wo?.plateState || wo?.licenseState]
      .filter(Boolean).join(" ")
    || "—";

  const mileage =
    (v.mileageIn != null || v.mileageOut != null || wo?.mileageIn != null || wo?.mileageOut != null
      || wo?.odometerIn != null || wo?.odometerOut != null || v.odometer != null || wo?.odometer != null)
    ? `${v.mileageIn ?? wo?.mileageIn ?? wo?.odometerIn ?? v.odometer ?? wo?.odometer ?? 0} / ${v.mileageOut ?? wo?.mileageOut ?? wo?.odometerOut ?? 0}`
    : "—";


  // Customer
  const custName = wo?.customer?.name
    || [wo?.customer?.firstName, wo?.customer?.lastName].filter(Boolean).join(" ")
    || wo?.customerLabel
    || "—";
  const custContact = (wo?.customer?.phone || wo?.customer?.mobile || "") + (wo?.customer?.email ? " • " + wo.customer.email : "");
  const custAddr = (wo?.customer?.address && (wo.customer.address.street || wo.customer.address.city))
    ? [wo.customer.address.street, wo.customer.address.city, wo.customer.address.state, wo.customer.address.zip].filter(Boolean).join(", ")
    : [wo?.customer?.addr1, wo?.customer?.addr2, wo?.customer?.city, wo?.customer?.state, wo?.customer?.zip].filter(Boolean).join(", ");

  // Work order meta
  const statusText = wo?.status || "—";
  const created    = fmtDate(wo?.createdAt || wo?.created || "");
  const arrival    = fmtDate(wo?.arrivalDate || wo?.checkInDate || "");
  const datesText  = [created ? `Created ${created}` : "", arrival ? `Arrival ${arrival}` : ""].filter(Boolean).join(" • ");
  const summaryText = stripDebugTokens(wo?.summary || "—");
  const notesText   = stripDebugTokens(wo?.description  || "—");

  // Items
  const rawItems = Array.isArray(wo?.items) ? wo.items : [];
  const blocks   = rawItems.map((it, i) => buildItemBlockData(it, i + 1));
  const itemsHTML = blocks.length
    ? blocks.map(renderItemBlockHTML).join("")
    : `
      <section class="item">
        <div class="item-head">
          <div class="item-title">No items listed</div>
          <div class="pill pending">Pending</div>
          <div class="item-desc">This is a placeholder — add parts/labor lines to the work order.</div>
        </div>
      </section>
    `;

  // Totals — read-only from persisted calc; show originals with (discount), totals are charged
  const calc = (wo?.billing?.calc) || wo?.calc || {};
  const cat  = calc.categories || {};

  const o = {
    parts: Number(cat?.parts?.original ?? calc.parts ?? 0),
    labor: Number(cat?.labor?.original ?? calc.labor ?? 0),
    fees:  Number(cat?.fees ?.original ?? (calc.fees ?? calc.other ?? 0)),
  };
  const c = {
    parts: Number(cat?.parts?.charged ?? calc.parts ?? 0),
    labor: Number(cat?.labor?.charged ?? calc.labor ?? 0),
    fees:  Number(cat?.fees ?.charged ?? (calc.fees ?? calc.other ?? 0)),
  };
  const d = {
    parts: Math.max(0, o.parts - c.parts),
    labor: Math.max(0, o.labor - c.labor),
    fees:  Math.max(0, o.fees  - c.fees),
  };

  const subtotal = Number(calc.subtotal ?? calc.subTotal ?? 0);
  const taxRate  = Number(calc.taxRate  ?? wo?.billing?.taxRate ?? 0);
  const tax      = Number(calc.tax ?? 0);
  const total    = Number(calc.total ?? 0);

  const origTotals = calc.originalTotals || {};
  const savedAmt   = Math.max(0, Number(origTotals.total ?? 0) - total);

  const paren  = (n) => `(${money(n)})`;
  const pctTxt = (r) => ((r > 1 ? r : r * 100).toFixed(2) + "%");
  const ann    = (n) => (n > 0.004 ? ` <span class="ann">${paren(n)}</span>` : "");

  let totalsRows = "";
  totalsRows += `<tr><td class="label">Parts</td><td class="value">${money(o.parts)}${ann(d.parts)}</td></tr>`;
  totalsRows += `<tr><td class="label">Labor</td><td class="value">${money(o.labor)}${ann(d.labor)}</td></tr>`;
  if (o.fees || d.fees) {
    totalsRows += `<tr><td class="label">Fees</td><td class="value">${money(o.fees)}${ann(d.fees)}</td></tr>`;
  }
  totalsRows += `<tr><td class="label">Subtotal</td><td class="value">${money(subtotal)}</td></tr>`;
  totalsRows += `<tr><td class="label">Tax (${pctTxt(taxRate)})</td><td class="value">${money(tax)}</td></tr>`;
  totalsRows += `<tr><td class="label">Total</td><td class="value">${money(total)}</td></tr>`;

  const youSavedHTML = savedAmt > 0.004
    ? `<div class="you-saved" style="text-align:right;margin-top:6px;font-weight:700">You saved ${money(savedAmt)}!</div>`
    : "";

  // 👉 NEW: build signature block + clean up terms if we have a real sig
  const sigBlock = buildSignatureBlockHTML(wo);
  let termsHTML  = buildTermsHTML(s);
  if (sigBlock.has) {
    termsHTML = termsHTML.replace(
      /<div class="sig-line"><\/div>\s*<div class="sig-label">Customer Signature<\/div>/i,
      ""
    );
  }

  const logoUrl =
    s?.logoUrl || s?.logo || s?.brand?.logoUrl || s?.logoPath || s?.logoDataUrl || s?.logoDataURL || s?.favicon || "";

  return `
<!doctype html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>Print WO ${esc(wo?.id || "")}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <link rel="stylesheet" href="${esc(options?.printCssHref || cfg.printCssHref)}" media="print"/>
  <link rel="stylesheet" href="${esc(options?.printCssHref || cfg.printCssHref)}"/>
  <style>html,body{margin:0;padding:0;background:#fff}</style>
</head>
<body>
<div id="printable" class="print-root">
  <div class="sheet">
    <!-- Header (same as Index) -->
    <div class="print-head">
      <div class="head-left">
        ${logoUrl ? `<img class="shop-logo" src="${esc(logoUrl)}" alt="Shop logo">` : `<img class="shop-logo" alt="Shop logo" style="display:none">`}
        <div>
          <div class="eyebrow">ReliaPro Work Order</div>
          <div class="h1">Work Order Summary</div>
          <div class="shop-name" style="font-weight:700;margin-top:4px;">${esc(s?.name || "ReliaPro Demo Shop")}</div>
          <div class="shop-addr">${esc(join([s?.addr1, s?.addr2, s?.city, s?.state, s?.zip], ", ")) || "123 Main St, Anytown, ST 00000"}</div>
          <div class="shop-contact">${esc(join([s?.phone, s?.email])) || "(555) 123-4567 • service@example.com"}</div>
        </div>
      </div>
      <div style="text-align:right;">
        <div class="h3" style="font-weight:700">Date</div>
        <div class="muted">${esc(fmtDate(wo?.date || new Date()))}</div>
        <div class="h3" style="margin-top:6px;font-weight:700">WO</div>
        <div style="font-weight:700;">${esc(wo?.id || "—")}</div>
        <div class="h3" style="margin-top:6px;font-weight:700">Technician</div>
        <div class="muted">${esc(wo?.tech || wo?.technician || wo?.assignedTo || "—")}</div>
      </div>
    </div>

    <!-- Identity (tight grid — verbatim class names) -->
    <div class="id-grid">
      <div class="id-block">
        <div class="h3">Vehicle</div>
        <div class="kvs kv">
          <div class="label">Name</div><div>${esc(stripDebugTokens(vehicleName))}</div>
          <div class="label">VIN</div><div>${esc(vehVIN)}</div>
          <div class="label">Plate</div><div>${esc(plate)}</div>
          <div class="label">Mileage (In/Out)</div><div>${esc(mileage)}</div>
        </div>
      </div>

      <div class="id-block">
        <div class="h3">Customer</div>
        <div class="kvs kv">
          <div class="label">Name</div><div>${esc(stripDebugTokens(custName))}</div>
          <div class="label">Contact</div><div>${esc(custContact || "Contact on file")}</div>
          <div class="label">Address</div><div>${esc(custAddr || "Address on file")}</div>
        </div>
      </div>

      <div class="id-block">
        <div class="h3">Work Order</div>
        <div class="kv">${esc(statusText)}</div>
        <div class="kv muted" style="margin-top:2px;">${esc(datesText || "—")}</div>
        <div class="summary-grid">
          <div>
            <div class="h3">Summary</div>
            <div class="kv">${esc(summaryText)}</div>
          </div>
          <div>
            <div class="h3">Notes</div>
            <div class="kv">${esc(notesText)}</div>
          </div>
        </div>
      </div>
    </div>

    <!-- Items -->
    <div class="items">
      <div class="h2">Itemized Work</div>
      ${itemsHTML}
    </div>

    <!-- Final: Terms + Totals (Index structure) -->
    <div class="final-grid">
<section class="sign-and-terms">
  <div class="terms ${sigBlock.has ? "has-real-sig" : ""}">
    ${termsHTML}
    ${sigBlock.has ? `<div class="sig-bottom" style="margin-top:12px;">${sigBlock.html}</div>` : ""}
  </div>
</section>


      <section class="totals">
        <div class="table">
          <table>
            <colgroup><col style="width:60%"><col style="width:40%"></colgroup>
            <tbody>
              ${totalsRows}
            </tbody>
          </table>
          ${youSavedHTML}
        </div>
      </section>
    </div>
  </div>
</div>
</body>
</html>
  `;
}


 // Filename helper
function filenameForWO(wo, ext = "html") {
  const id = (wo?.id || "WO").toString().replace(/[^\w.-]+/g, "_");
  const d  = new Date().toISOString().slice(0,10);
  return `ReliaPro-WO-${id}-${d}.${ext}`;
}

// Turn the rendered HTML into a downloaded file (labels-like flow)
async function download(payload) {
  const html = renderHTML(payload);
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement("a");
  const name = filenameForWO(payload?.workOrder, "html");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 0);
}

// Convenience: fetch by id then download
async function downloadById(id) {
  if (!id) throw new Error("Missing work order id");
  const [wo, shop] = await Promise.all([loadWOById(id), loadShop()]);
  return download({ workOrder: wo, shop, options: { printCssHref: cfg.printCssHref } });
}

// Wait for fonts/images/styles (clean print)
function whenAssetsReady(win) {
  const doc = win.document;

  // 1) fonts
  const fontsReady =
    doc.fonts && doc.fonts.ready
      ? doc.fonts.ready.catch(() => {})
      : Promise.resolve();

  // 2) images
  const imgs = Array.from(doc.images || []);
  const imgsReady = Promise.all(
    imgs.map((img) => {
      if (img.complete) return Promise.resolve();
      return new Promise((res) => {
        img.addEventListener("load", res, { once: true });
        img.addEventListener("error", res, { once: true });
      });
    })
  );

  // 3) stylesheets
  const links = Array.from(
    doc.querySelectorAll('link[rel="stylesheet"]')
  );
  const stylesReady = Promise.all(
    links.map((link) => {
      // if it already loaded
      if (link.sheet) return Promise.resolve();
      return new Promise((res) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          res();
        };
        link.addEventListener("load", finish, { once: true });
        link.addEventListener("error", finish, { once: true });
        // safety timeout
        setTimeout(finish, 1200);
      });
    })
  );

  return Promise.all([fontsReady, imgsReady, stylesReady]).then(
    () =>
      new Promise((res) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(res)
        )
      )
  );
}


async function openInIframe(html) {
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.top = "-10000px";   // off-screen but rendered
  iframe.style.left = "0";
  iframe.style.width = "900px";    // non-zero makes Safari happier
  iframe.style.height = "1200px";  // non-zero makes Edge happier
  iframe.style.border = "0";
  iframe.setAttribute("sandbox", "allow-modals allow-same-origin allow-scripts");
  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  const doc = win.document;
  doc.open();
  doc.write(html);
  doc.close();

  await whenAssetsReady(win);

  return {
    win,
    destroy() {
      iframe.remove();
    },
  };
}
async function openInWindow(html) {
  const win = window.open("", "_blank", "noopener,noreferrer");
  if (!win) {
    // popup blocked — you can handle this differently if you want
    throw new Error("Popup was blocked by the browser");
  }
  const doc = win.document;
  doc.open();
  doc.write(html);
  doc.close();

  await whenAssetsReady(win);

  return {
    win,
    destroy() {
      try {
        win.close();
      } catch (e) {
        // ignore
      }
    },
  };
}

// Open printable HTML in an in-page dialog (no popup, safe print)
async function openInDialog(html, options = {}) {
  const id = "wo-print-dialog-overlay";
  // remove any existing dialog first
  const prev = document.getElementById(id);
  if (prev) prev.remove();

  const overlay = document.createElement("div");
  overlay.id = id;
  overlay.innerHTML = `
    <style>
      #wo-print-dialog-overlay {
        position: fixed;
        inset: 0;
        background: rgba(5, 8, 15, 0.45);
        backdrop-filter: blur(3px);
        z-index: 9999;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
      }
      .wo-print-dialog {
        background: #fff;
        width: min(1100px, 100%);
        height: min(96vh, 1000px);
        display: flex;
        flex-direction: column;
        border-radius: 10px;
        box-shadow: 0 18px 50px rgba(0,0,0,.25);
        overflow: hidden;
      }
      .wo-print-dialog-bar {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 10px 14px;
        border-bottom: 1px solid rgba(15,23,42,.08);
        background: #f8fafc;
      }
      .wo-print-dialog-title {
        font-weight: 600;
      }
      .wo-print-spacer { flex: 1; }
      .wo-print-btn {
        border: 0;
        background: #0f172a;
        color: #fff;
        font: 500 13px/1.4 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        border-radius: 6px;
        padding: 6px 10px;
        cursor: pointer;
      }
      .wo-print-btn.secondary {
        background: #e2e8f0;
        color: #0f172a;
      }
      .wo-print-dialog-body {
        flex: 1;
        background: #eef2f7;
      }
      .wo-print-frame {
        width: 100%;
        height: 100%;
        border: 0;
        background: #fff;
      }
    </style>
    <div class="wo-print-dialog" role="dialog" aria-modal="true" aria-label="Work Order Preview">
      <div class="wo-print-dialog-bar">
        <div class="wo-print-dialog-title">Work Order Preview</div>
        <div class="wo-print-spacer"></div>
        <button type="button" class="wo-print-btn" data-act="print">Print</button>
        <button type="button" class="wo-print-btn secondary" data-act="close">Close</button>
      </div>
      <div class="wo-print-dialog-body">
        <iframe class="wo-print-frame" title="Work Order Preview"></iframe>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const frame = overlay.querySelector("iframe.wo-print-frame");
  // this HTML already has:
  //   <link rel="stylesheet" href="/public/print.css" media="print">
  //   <link rel="stylesheet" href="/public/print.css">
  // …so it will be styled.
  frame.srcdoc = html;

  // wait for iframe to load, then wait for its assets
  await new Promise((resolve) => {
    frame.addEventListener("load", resolve, { once: true });
  });
  const win = frame.contentWindow;
  if (win) {
    await whenAssetsReady(win);
  }

  const btnPrint = overlay.querySelector("[data-act='print']");
  const btnClose = overlay.querySelector("[data-act='close']");

  btnClose.addEventListener("click", () => overlay.remove());
  btnPrint.addEventListener("click", () => {
    if (!frame.contentWindow) return;
    frame.contentWindow.focus();
    frame.contentWindow.print();
  });

  return {
    win,
    destroy() {
      overlay.remove();
    }
  };
}

async function open(payload) {
  const html = renderHTML(payload);
  const target = cfg.printTarget || "auto";

  // NEW: in-page dialog, no popup → no HTML download fallback
  if (target === "dialog") {
    return await openInDialog(html, payload?.options || {});
  }

  if (target === "download") {
    await download(payload);
    return { win: window, destroy() {} };
  }

  if (target === "window") {
    try { return await openInWindow(html); }
    catch (e) {
      await download(payload);
      throw e;
    }
  }

  if (target === "iframe") {
    return openInIframe(html);
  }

  // auto: prefer iframe, then window
  try { return await openInIframe(html); }
  catch { return await openInWindow(html); }
}

// Central print orchestrator — for dialog we just open and let the user click Print
async function print(payload) {
  const target =
    (payload && payload.options && payload.options.printTarget) ||
    cfg.printTarget ||
    "auto";

  const ctx = await open(payload);
  if (!ctx) return;

  // dialog → user hits the Print button inside the dialog
  if (target === "dialog") {
    return;
  }

  const win = ctx.win;
  const destroy = ctx.destroy || function () {};
  if (!win) return;

  setTimeout(() => {
    try {
      win.focus();
      win.print();
    } catch (err) {
      console.error("[WOPrint] window.print() failed", err);
    } finally {
      setTimeout(() => {
        try { destroy(); } catch (_) {}
      }, 400);
    }
  }, 80);
}


  // ----------------------------- data loading ----------------------------
  async function loadShop() {
    if (cfg.shop) return cfg.shop;
    if (root.SHOP) return root.SHOP;
    try { return (await fetchJSON(cfg.apiBase + "/shop.php")) || {}; }
    catch {
      try { return (await fetchJSON(baseHref + "shop.json")) || {}; }
      catch { return {}; }
    }
  }

  // Prefer the plural endpoint with ?id=, then fallbacks (same as before)
  async function loadWOFromApis(id) {
    const want = String(id || "").trim();
    if (!want) throw new Error("Missing work order id");

    try {
      const w = await fetchJSON(cfg.apiBase + "/workorders.php?id=" + encodeURIComponent(id));
      if (w && (w.id || w.wo || w.WO || w.code)) return w;
    } catch {}

    try {
      const w = await fetchJSON(cfg.apiBase + "/workorder.php?id=" + encodeURIComponent(id));
      if (w && (w.id || w.wo || w.WO || w.code)) return w;
    } catch {}

    const lists = [
      () => fetchJSON(cfg.apiBase + "/workorders.php"),
      () => fetchJSON(baseHref + "workorders.json"),
    ];
    for (const getList of lists) {
      try {
        const arr = await getList();
        if (Array.isArray(arr)) {
          const found = arr.find(x => {
            const xid = String(x?.id || x?.workOrderId || x?.wo || x?.WO || x?.code || "").toLowerCase();
            return xid === want.toLowerCase();
          });
          if (found) return found;
        }
      } catch {}
    }

    throw new Error("Work order not found: " + want);
  }

  // fill in vehicle/customer if we have IDs but not full objects
 
// REPLACE the whole enrichRefs with this:
async function enrichRefs(wo) {
  const out = { ...wo };

  // ---------- Asset / Vehicle ----------
  const assetId =
    out.assetId ||
    out.assetID ||
    out.vehId ||
    out.vehicleId ||
    out.vehicle_id ||
    out.assetCode ||
    (out.asset && (out.asset.assetId || out.asset.id || out.asset.code)) ||
    (out.vehicle && (out.vehicle.assetId || out.vehicle.id)) ||
    null;

  if (!out.vehicle && assetId) {
    try {
      out.vehicle = await fetchJSON(cfg.apiBase + "/asset.php?id=" + encodeURIComponent(assetId));
    } catch {
      try {
        const list = await fetchJSON(cfg.apiBase + "/assets.php");
        if (Array.isArray(list)) {
          out.vehicle =
            list.find(
              (a) =>
                String(a.id) === String(assetId) ||
                String(a.assetId) === String(assetId)
            ) || null;
        }
      } catch {}
      if (!out.vehicle) {
        try {
          const assets = await fetchJSON(baseHref + "assets.json");
          if (Array.isArray(assets)) {
            out.vehicle =
              assets.find(
                (a) =>
                  String(a.id) === String(assetId) ||
                  String(a.assetId) === String(assetId)
              ) || null;
          }
        } catch {}
      }
    }
  }

  // Minimal synthesized vehicle from WO snapshot fields if needed
  if (!out.vehicle) {
    const y  = out.assetYear || out.year || out.modelYear;
    const mk = out.assetMake || out.make;
    const md = out.assetModel || out.model;
    const tr = out.assetTrim || out.trim || out.submodel;
    const vin = out.assetVIN || out.assetVin || out.vin || out.VIN;
    const plate = out.assetPlate || out.plate || out.license || out.licensePlate;
    const plateState = out.assetPlateState || out.plateState || out.licenseState || out.state;
    const mileageIn  = out.mileageIn  ?? out.vehicle?.mileageIn  ?? out.odometerIn  ?? out.odometer;
    const mileageOut = out.mileageOut ?? out.vehicle?.mileageOut ?? out.odometerOut ?? null;

    if (y || mk || md || tr || vin || plate) {
      out.vehicle = {
        name: [y, mk, md, tr].filter(Boolean).join(" "),
        year: y, make: mk, model: md, trim: tr,
        vin, plate, plateState,
        mileageIn, mileageOut,
      };
    }
  }

  // ---------- Customer ----------
  const customerId =
    out.customerId ||
    out.customerID ||
    (out.customer && out.customer.id) ||
    out.customer_id ||
    null;

  if (!out.customer && customerId) {
    try {
      out.customer = await fetchJSON(cfg.apiBase + "/customer.php?id=" + encodeURIComponent(customerId));
    } catch {
      try {
        const list = await fetchJSON(cfg.apiBase + "/customers.php");
        if (Array.isArray(list)) {
          out.customer =
            list.find(
              (c) =>
                String(c.id) === String(customerId) ||
                String(c.customerId) === String(customerId)
            ) || null;
        }
      } catch {}
      if (!out.customer) {
        try {
          const custs = await fetchJSON(baseHref + "customers.json");
          if (Array.isArray(custs)) {
            out.customer =
              custs.find(
                (c) =>
                  String(c.id) === String(customerId) ||
                  String(c.customerId) === String(customerId)
              ) || null;
          }
        } catch {}
      }
    }
  }

  if (!out.customer && (out.customerLabel || out.customer_name || out.customerFirstName || out.customerLastName)) {
    const name =
      out.customerLabel ||
      out.customer_name ||
      [out.customerFirstName, out.customerLastName].filter(Boolean).join(" ");
    out.customer = { name };
  }

  return out;
}


  async function loadWOById(id) {
    const raw = await loadWOFromApis(id);
    return enrichRefs(raw);
  }

  // ----------------------------- actual PRINT orchestrator -----------------------------
  async function print(payload) {
    let target;
    try {
      // this will either use the pre-opened window (below) or open a new one and
      // it already injects /public/print.css for us
      target = await open(payload);
    } catch (err) {
      // if popups are blocked, open() already fell back to download(html)
      console.warn("[WOPrint] open() failed, HTML was downloaded instead:", err);
      return;
    }

    if (!target || !target.win) return;

    const { win, destroy } = target;

    // give the window a tick to paint CSS/images
    setTimeout(() => {
      try {
        win.focus();
        win.print();               // <-- this is the browser dialog → pick “Save as PDF”
      } catch (err) {
        console.error("[WOPrint] window.print() failed:", err);
      } finally {
        // close the print window / remove the iframe after a bit
        setTimeout(() => {
          try { destroy(); } catch (_) {}
        }, 400);
      }
    }, 90);
  }

  // ------------------------------ public API -----------------------------
async function printById(id) {
  if (!id) throw new Error("Missing work order id");
  const [wo, shop] = await Promise.all([loadWOById(id), loadShop()]);
  return print({
    workOrder: wo,
    shop,
    options: {
      printCssHref: cfg.printCssHref,
      printTarget:  cfg.printTarget    // <— important
    }
  });
}

  async function promptAndPrint() {
    const id = (root.prompt && root.prompt("Enter Work Order ID")) || "";
    if (!id.trim()) return;
    return printById(id.trim());
  }

  function init(opts = {}) {
    if (opts.apiBase) cfg.apiBase = opts.apiBase;
    if (opts.printCssHref) cfg.printCssHref = opts.printCssHref;
    if (opts.shop) cfg.shop = opts.shop;

    // Ctrl/Cmd+P shortcut
    document.addEventListener(
      "keydown",
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        if ((e.key || "").toLowerCase() !== "p") return;
        if (!document.activeElement || document.activeElement === document.body) {
          e.preventDefault();
          promptAndPrint().catch((err) => alert("Print failed: " + err.message));
        }
      },
      { passive: false }
    );
    return cfg;
  }

  root.WOPrint = {
    version: "1.5.1",
    config: cfg,
    init,
    printById,
    promptAndPrint,
    render: (workOrder, shop, options) => renderHTML({ workOrder, shop, options }),
    open:   (workOrder, shop, options) => open({ workOrder, shop, options }),
    print:  (workOrder, shop, options) => print({ workOrder, shop, options }),
    downloadById,
    download: (wo, shop, options) => download({ workOrder: wo, shop, options }),
  };
})(window);

