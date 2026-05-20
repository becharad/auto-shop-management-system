/* inspection-drawer.js — slide-out drawer to run inspections inline (dropdown -> iframe)
 *
 * Public API:
 *   InspectionDrawer.openCreate(assetId: string, assetClass: string)
 *   InspectionDrawer.openList(assetId: string) // added: list + Continue/View
 *
 * Dependencies:
 *   - Same-origin access to /public/inspection-runner.html
 *   - API:
 *       • GET  /api/inspections.php?action=list_for_asset&assetClass=...
 *       • GET  /api/inspections.php?action=list_results&assetId=...
 *       • POST /api/inspections.php?action=start_execution
 *
 * Last Revised: 2025-10-04
 * Notes:
 *   - Preserves baseline structure/animations/styles.
 *   - Adds: (1) list view that shows Continue for in-progress
 *           (2) an auto-upgrade pass that rewires asset.html page list
 *               so in_progress rows show Continue and open the inline runner.
 */
(function () {
  "use strict";
  if (window.InspectionDrawer) return;

  var API = (window.API) || "/api";
  var API_BASE = API + "/inspections.php";
  var CSS_ID = "inspection-drawer-styles";

  function injectStyles() {
    if (document.getElementById(CSS_ID)) return;
    var s = document.createElement("style");
    s.id = CSS_ID;
    s.textContent =
      ".id-scrim{position:fixed;inset:0;background:rgba(0,0,0,.45);backdrop-filter:saturate(1.1) blur(2px);z-index:9998;opacity:0;transition:opacity .18s ease}" +
      ".id-wrap{position:fixed;inset:0;display:flex;justify-content:flex-end;z-index:9999;pointer-events:none}" +
      ".id-panel{width:min(720px,100%);max-width:100%;height:100%;background:rgba(12,20,36,.98);border-left:1px solid #21304a;box-shadow:-22px 0 60px rgba(0,0,0,.35);transform:translateX(100%);transition:transform .22s ease;border-top-left-radius:14px;border-bottom-left-radius:14px;pointer-events:auto;display:flex;flex-direction:column}" +
      ".id-header{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 14px;border-bottom:1px solid #21304a;background:#0f172a;position:sticky;top:0;z-index:2}" +
      ".id-title{font-weight:700}" +
      ".id-btn{border:1px solid #21304a;background:#0f1b30;color:#e6f0ff;padding:8px 12px;border-radius:10px;cursor:pointer}" +
      ".id-btn.primary{background:linear-gradient(135deg,#4ea1ff,#2563eb);color:#001a33;border-color:transparent}" +
      ".id-body{padding:14px;overflow:auto;flex:1;display:flex;flex-direction:column;gap:12px}" +
      ".id-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}" +
      ".id-select{flex:1;min-width:220px;background:#0f1b30;border:1px solid #21304a;color:#e6f0ff;border-radius:10px;padding:8px}" +
      ".id-meta{font-size:12px;color:#9bb3d3}" +
      ".id-iframe{width:100%;height:100%;border:0;border-radius:10px;background:#0a1323}" +
      ".id-hidden{display:none}" +
      /* list cards */
      ".id-list{display:flex;flex-direction:column;gap:10px}" +
      ".id-card{border:1px solid #21304a;border-radius:10px;padding:10px;background:#0f172a;display:flex;justify-content:space-between;align-items:center}" +
      ".id-card .meta{font-size:12px;color:#9bb3d3}" +
      ".id-card button{padding:6px 10px;border-radius:8px;border:1px solid #21304a;background:#0f1b30;color:#e6f0ff;cursor:pointer}" +
      ".id-card button.primary{background:linear-gradient(135deg,#4ea1ff,#2563eb);color:#001a33;border-color:transparent}";
    document.head.appendChild(s);
  }

  function layout(titleText) {
    injectStyles();

    var scrim = document.createElement("div");
    scrim.className = "id-scrim";

    var wrap = document.createElement("div");
    wrap.className = "id-wrap";

    var panel = document.createElement("div");
    panel.className = "id-panel";

    var header = document.createElement("div");
    header.className = "id-header";

    var title = document.createElement("div");
    title.className = "id-title";
    title.textContent = titleText || "Create Inspection";

    var close = document.createElement("button");
    close.className = "id-btn";
    close.textContent = "Close";
    close.addEventListener("click", function () {
      closeDrawer(wrap, scrim, panel);
    });

    header.appendChild(title);
    header.appendChild(close);

    var body = document.createElement("div");
    body.className = "id-body";

    panel.appendChild(header);
    panel.appendChild(body);
    wrap.appendChild(panel);
    document.body.appendChild(scrim);
    document.body.appendChild(wrap);
    document.body.classList.add("modal-lock");

    requestAnimationFrame(function () {
      scrim.style.opacity = "1";
      panel.style.transform = "translateX(0)";
    });

    function onEsc(e) {
      if (e.key === "Escape") {
        closeDrawer(wrap, scrim, panel);
        window.removeEventListener("keydown", onEsc);
      }
    }
    window.addEventListener("keydown", onEsc);
    scrim.addEventListener("click", function (e) {
      if (e.target === scrim) {
        closeDrawer(wrap, scrim, panel);
        window.removeEventListener("keydown", onEsc);
      }
    });

    return { scrim: scrim, wrap: wrap, panel: panel, title: title, body: body };
  }

  function closeDrawer(wrap, scrim, panel) {
    try {
      panel.style.transform = "translateX(100%)";
      scrim.style.opacity = "0";
      setTimeout(function () {
        if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap);
        if (scrim && scrim.parentNode) scrim.parentNode.removeChild(scrim);
        document.body.classList.remove("modal-lock");
      }, 200);
    } catch (e) { /* no-op */ }
  }

  // --- Workflows picker (baseline) ------------------------------------------
  function listForAssetClass(assetClass) {
    var url =
      API_BASE +
      "?" +
      new URLSearchParams({
        action: "list_for_asset",
        assetClass: assetClass || ""
      }).toString();
    return fetch(url, { cache: "no-store" }).then(function (res) {
      if (!res.ok) throw new Error("Failed to load workflows");
      return res.json();
    });
  }

  function renderPicker(body, items, onRun) {
    body.innerHTML = "";

    var row = document.createElement("div");
    row.className = "id-row";

    var select = document.createElement("select");
    select.className = "id-select";
    select.setAttribute("aria-label", "Select inspection workflow");

    items.forEach(function (i) {
      var opt = document.createElement("option");
      opt.value = i.key;
      opt.textContent = i.name || i.key;
      opt.dataset.version = String(i.version || 1);
      opt.dataset.assign =
        (Array.isArray(i.assignToClasses) && i.assignToClasses.length
          ? i.assignToClasses.join(", ")
          : "global");
      select.appendChild(opt);
    });

    var runBtn = document.createElement("button");
    runBtn.className = "id-btn primary";
    runBtn.textContent = "Run Inspection";

    row.appendChild(select);
    row.appendChild(runBtn);

    var meta = document.createElement("div");
    meta.className = "id-meta";

    function updateMeta() {
      var current = null;
      for (var k = 0; k < items.length; k++) {
        if (items[k].key === select.value) {
          current = items[k];
          break;
        }
      }
      if (current) {
        meta.textContent =
          "v" +
          String(current.version || 1) +
          " — " +
          (current.description ? String(current.description).trim() : "");
      } else {
        meta.textContent = "";
      }
    }
    select.addEventListener("change", updateMeta);
    updateMeta();

    var frameWrap = document.createElement("div");
    frameWrap.style.cssText = "flex:1; min-height: 420px;";

    var iframe = document.createElement("iframe");
    iframe.className = "id-iframe id-hidden";
    frameWrap.appendChild(iframe);

    runBtn.addEventListener("click", function () {
      if (!select.value) return;
      onRun(select.value, iframe);
    });

    body.appendChild(row);
    body.appendChild(meta);
    body.appendChild(frameWrap);
  }

  function runInIframe(iframe, params) {
    var qs = new URLSearchParams(params).toString();
    iframe.src = "/public/inspection-runner.html?" + qs;
    iframe.classList.remove("id-hidden");
  }

  // --- List existing executions + Continue/View -----------------------------
  function normalizeInProgress(status) {
    var s = String(status || "").toLowerCase();
    var flat = s.replace(/[^a-z]/g, "");
    return (
      flat.includes("inprogress") ||
      flat.includes("started") ||
      flat.includes("open") ||
      flat.includes("ongoing") ||
      flat.includes("draft") ||
      flat.includes("pending") ||
      flat.includes("partial")
    );
  }

  function listInspections(assetId, body) {
    var url =
      API_BASE +
      "?" +
      new URLSearchParams({
        action: "list_results",
        assetId: assetId || ""
      }).toString();

    fetch(url, { cache: "no-store" })
      .then(function (res) {
        if (!res.ok) throw new Error("Failed to load");
        return res.json();
      })
      .then(function (items) {
        body.innerHTML = "";
        if (!Array.isArray(items) || !items.length) {
          body.innerHTML = '<div class="id-meta">No inspections found.</div>';
          return;
        }
        var list = document.createElement("div");
        list.className = "id-list";

        items.forEach(function (item) {
          var card = document.createElement("div");
          card.className = "id-card";

          var left = document.createElement("div");
          left.innerHTML =
            "<div><b>" + (item.workflowName || item.workflowKey || "Inspection") + "</b></div>" +
            "<div class='meta'>" +
            (item.version ? ("v" + item.version + " • ") : "") +
            (item.startedAt || "") +
            (item.status ? (" • " + item.status) : "") +
            "</div>";

          var btn = document.createElement("button");
          if (normalizeInProgress(item.status)) {
            btn.textContent = "Continue";
            btn.className = "primary";
            btn.onclick = function () {
              var qs = new URLSearchParams({
                executionId: item.id,
                assetId: assetId,
                workflow: item.workflowKey || ""
              });
              runInIframe(ensureIframe(body), Object.fromEntries(qs));
            };
          } else {
            btn.textContent = "View";
            btn.onclick = function () {
              if (window.InspectionResultDrawer && window.InspectionResultDrawer.open) {
                window.InspectionResultDrawer.open(item.id);
              }
            };
          }

          card.appendChild(left);
          card.appendChild(btn);
          list.appendChild(card);
        });

        body.appendChild(list);
      })
      .catch(function (err) {
        body.innerHTML =
          '<div class="id-meta">Error loading: ' +
          (err && err.message ? err.message : String(err)) +
          "</div>";
      });
  }

  function ensureIframe(body) {
    var iframe = body.querySelector(".id-iframe");
    if (!iframe) {
      iframe = document.createElement("iframe");
      iframe.className = "id-iframe";
      iframe.setAttribute("allow", "camera;microphone");
      body.appendChild(iframe);
    }
    iframe.classList.remove("id-hidden");
    return iframe;
  }

  // --- Public API (baseline + added openList) -------------------------------
  function openCreate(assetId, assetClass) {
    var parts = layout("Create Inspection");
    listForAssetClass(assetClass)
      .then(function (items) {
        if (!Array.isArray(items) || !items.length) {
          parts.body.innerHTML =
            '<div class="id-meta">No available inspection workflows for this asset class.</div>';
          return;
        }
        renderPicker(parts.body, items, function (workflowKey, iframe) {
          parts.title.textContent = "Run Inspection";
          runInIframe(iframe, {
            assetId: assetId,
            assetClass: assetClass,
            workflow: workflowKey
          });
        });
      })
      .catch(function (err) {
        parts.body.innerHTML =
          '<div class="id-meta">Error: ' +
          (err && err.message ? err.message : String(err)) +
          "</div>";
      });
  }

  function openList(assetId) {
    var parts = layout("Inspections");
    listInspections(assetId, parts.body);
  }

  // --- Auto-upgrade the existing asset.html "Inspections" list --------------
  // If the page already renders a static list with "View" + a visible status
  // line that equals "in_progress", convert that button to "Continue" and wire
  // it to the inline runner. This avoids editing asset.html for now.
  (function autoUpgradeAssetList(){
    // Run after DOM is ready
    var run = function(){
      try{
        var container = document.querySelector("section, .inspections, #inspections, [data-section='inspections']");
        if (!container) container = document.body; // best effort
        // Find all visible status lines that include "in_progress"
        var nodes = Array.from(container.querySelectorAll("*")).filter(function(n){
          return /\bin[_\s-]?progress\b/i.test((n.textContent || "").trim());
        });
        nodes.forEach(function(statusNode){
          // Find a nearby "View" button in the same card-ish block
          var card = statusNode.closest(".card, .id-card, div");
          if (!card) return;
          var btn = Array.from(card.querySelectorAll("button")).find(function(b){
            return /view/i.test(b.textContent || "");
          });
          // Extract executionId from the card text (UUID pattern) or data-* attrs
          var text = (card.textContent || "");
          var match = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i);
          var executionId = (card.dataset && card.dataset.exec) || (match ? match[0] : null);
          // Extract assetId from current URL (?id=...)
          var urlp = new URLSearchParams(location.search);
          var assetId = urlp.get("id") || "";
          // Extract workflowKey from first bold/name area if present
          var wf = (card.querySelector("b, strong") || {}).textContent || "";
          if (btn && executionId) {
            btn.textContent = "Continue";
            btn.classList.add("primary");
            btn.onclick = function(){
              var qs = new URLSearchParams({ executionId: executionId, assetId: assetId, workflow: wf });
              // Create a small runner drawer on demand
              var parts = layout("Inspection Runner");
              runInIframe(ensureIframe(parts.body), Object.fromEntries(qs));
            };
          }
        });
      }catch(e){}
    };
    if (document.readyState === "complete" || document.readyState === "interactive") {
      setTimeout(run, 0);
    } else {
      document.addEventListener("DOMContentLoaded", run, { once: true });
    }
  })();

  window.InspectionDrawer = { openCreate: openCreate, openList: openList };
})();
