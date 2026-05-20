// /public/inspection-builder-drawer.js
(function () {
  "use strict";
  if (window.InspectionBuilderDrawer) return;

  function injectStyles() {
    if (document.getElementById("ibd-styles")) return;
    const s = document.createElement("style");
    s.id = "ibd-styles";
    s.textContent = `
      .ibd-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.35);backdrop-filter:blur(2px);
        display:flex;justify-content:flex-end;z-index:9998;opacity:0;transition:opacity .12s ease}
      .ibd-backdrop.ibd-show{opacity:1}
      .ibd{width:min(560px,100%);height:100%;background:#0b1222;color:#e6f0ff;display:flex;flex-direction:column;
        box-shadow:-8px 0 24px rgba(0,0,0,.4);transform:translateX(4%);transition:transform .12s ease}
      .ibd-show .ibd{transform:translateX(0)}
      .ibd-h{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid #21304a;background:#0b1222}
      .ibd-title{font-weight:700;font-size:16px}
      .ibd-btn{border:1px solid #21304a;background:#0f1b30;color:#e6f0ff;padding:6px 10px;border-radius:10px;cursor:pointer}
      .ibd-btn:active{transform:translateY(1px)}
      .ibd-body{padding:14px;overflow:auto;display:flex;flex-direction:column;gap:12px}
      .row{display:grid;grid-template-columns:120px 1fr;gap:8px;align-items:center}
      .muted{color:#9bb3d3;font-size:12px}
      .mono{font-family:Consolas,ui-monospace,Menlo,monospace}
      .pill{display:inline-block;padding:2px 8px;border-radius:999px;border:1px solid #21304a;font-size:12px;color:#9bb3d3}
      .id-iframe{width:100%;height:calc(100dvh - 72px);border:0}
      body.modal-lock{overflow:hidden}
      @media (max-width: 480px){ .row{grid-template-columns:1fr} }
    `;
    document.head.appendChild(s);
  }

  let _scrollY = 0;
  function lock(){ _scrollY = window.scrollY||0; document.body.classList.add('modal-lock'); document.body.style.top=`-${_scrollY}px`; document.body.style.position='fixed'; document.body.style.width='100%'; }
  function unlock(){ document.body.classList.remove('modal-lock'); document.body.style.position=''; document.body.style.top=''; document.body.style.width=''; window.scrollTo(0,_scrollY||0); }

  async function getJSON(url) {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error(await r.text());
    return r.json();
  }

  function base(title) {
    injectStyles();
    const back = document.createElement("div"); back.className = "ibd-backdrop";
    const panel = document.createElement("div"); panel.className = "ibd"; panel.setAttribute("role","dialog"); panel.setAttribute("aria-modal","true");
    panel.innerHTML = `
      <div class="ibd-h">
        <div class="ibd-title">${title || "Inspection"}</div>
        <div style="display:flex;gap:8px"><button class="ibd-btn" data-close>Close</button></div>
      </div>
      <div class="ibd-body"></div>`;
    back.appendChild(panel);
    const body = panel.querySelector(".ibd-body");
    const closeBtn = panel.querySelector("[data-close]");

    function close(){
      back.classList.remove('ibd-show');
      setTimeout(()=>{ try{ back.remove(); }catch{} unlock(); document.removeEventListener('keydown', onKey); }, 140);
    }
    const onKey = (e)=>{ if (e.key==='Escape') close(); };
    back.addEventListener('click', (e)=>{ if (e.target===back) close(); });
    document.addEventListener('keydown', onKey);
    closeBtn.addEventListener('click', close);

    document.body.appendChild(back);
    lock(); requestAnimationFrame(()=> back.classList.add('ibd-show'));
    return { body, close };
  }

  function esc(s){ return String(s ?? "").replace(/[&<>"]/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;" }[c])); }
  function statusBadge(status) {
    const v = String(status || "").toLowerCase();
    if (v === "published") return `<span class="pill" style="color:#22c55e;border-color:rgba(34,197,94,.35)">Published</span>`;
    if (v === "archived")  return `<span class="pill" style="color:#94a3b8;border-color:#334155">Archived</span>`;
    return `<span class="pill" style="color:#f59e0b;border-color:rgba(245,158,11,.35)">Draft</span>`;
  }

  function pickSteps(wf, version){
    const vnum = Number(version || wf.version || wf.currentVersion || 1);
    const ver = (wf.versions || []).find(v=>Number(v.version)===vnum) || (wf.versions||[])[0] || null;
    if (ver && Array.isArray(ver.steps)) return { steps: ver.steps, status: ver.status || wf.status, version: vnum };
    return { steps: wf.steps || [], status: wf.status, version: vnum };
  }

  function renderView(wf, body, forcedVersion){
    const { steps, status, version } = pickSteps(wf, forcedVersion);
    body.innerHTML = `
      <div class="row"><div class="muted">Name</div><div>${esc(wf.name || "")}</div></div>
      <div class="row"><div class="muted">Key</div><div class="mono">${esc(wf.key || "")}</div></div>
      <div class="row"><div class="muted">Version</div><div>${Number(version || 1)}</div></div>
      <div class="row"><div class="muted">Status</div><div>${statusBadge(status)}</div></div>
      <div class="row"><div class="muted">Assigned To</div><div>${(wf.assignToClasses || wf.assignTo || []).map(esc).join(", ")}</div></div>
      <div class="row"><div class="muted">Description</div><div>${esc(wf.description || "")}</div></div>
      <div class="row"><div class="muted">Steps</div>
        <div>
          ${steps.length ? "" : '<div class="muted">No steps</div>'}
          ${steps.map((s,i)=>`
            <div style="border:1px solid #21304a;border-radius:10px;padding:8px;margin:6px 0;background:#0f1b30">
              <div style="display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap">
                <div>
                  <div style="font-weight:700">${esc(s.title || s.type || ("Step " + (i + 1)))}</div>
                  <div class="muted" style="font-size:12px">${esc(s.type || "")}</div>
                </div>
                ${s.required ? '<span class="pill">Required</span>' : ""}
              </div>
            </div>
          `).join("")}
        </div>
      </div>`;
  }

  // Public
  async function openView({ key, version }) {
    const { body } = base("Inspection — Details");
    body.innerHTML = `<div class="muted">Loading…</div>`;
    try {
      const qs = new URLSearchParams({ action: "get_workflow", key });
      if (version != null) qs.set("version", String(version));
      const api = (window.API || "/api") + "/inspections.php?" + qs.toString();
      const wf = await getJSON(api);
      renderView(wf, body, version);
    } catch (e) {
      body.innerHTML = `<div style="color:#ffb4b4">Failed to load: ${esc(e?.message || String(e))}</div>`;
    }
  }

  function openIframe(src, { title } = {}) {
    const { body } = base(title || "Inspection — Editor");
    const iframe = document.createElement("iframe");
    iframe.className = "id-iframe";
    iframe.src = src;
    iframe.setAttribute("title", title || "Editor");
    body.innerHTML = "";
    body.appendChild(iframe);
  }

  // Back-compat shim for old callers (not used by new flow)
  function open(meta){ const key = meta && (meta.key || meta.workflowKey); return key ? openView({ key }) : openIframe("inspection-builder.html", { title:"Inspection — Editor" }); }

  window.InspectionBuilderDrawer = { open, openView, openIframe };
})();
