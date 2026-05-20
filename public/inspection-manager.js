// /public/inspection-manager.js
// Inspection Manager v8 — "New" is in-memory only; hydrate grid; archive/unarchive actions.
(function () {
  "use strict";

  const API_BASE = (typeof API !== "undefined" ? API : "/api") + "/inspections.php";
  const $  = (q, r = document) => r.querySelector(q);
  const $$ = (q, r = document) => Array.from(r.querySelectorAll(q));

  const tbody   = $("#tbody");
  const q       = $("#q");
  const fStatus = $("#fStatus");
  const btnNew  = $("#btnNew");

  let all = [];

  // --- utils ---
  function esc(s){ return String(s ?? "").replace(/[&<>"]/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;" }[c])); }
  function escAttr(s){ return String(s ?? "").replace(/"/g, "&quot;"); }
  async function getJSON(url){
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error(await r.text());
    return r.json();
  }
  async function postJSON(url, body){
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type":"application/json" },
      body: JSON.stringify(body || {}),
      cache: "no-store"
    });
    if (!r.ok) throw new Error(await r.text());
    return r.json();
  }

  // --- data ---
  async function listWorkflows(){
    const url = API_BASE + "?" + new URLSearchParams({ action: "list_workflows", _ts: Date.now() }).toString();
    const res = await getJSON(url);
    all = Array.isArray(res) ? res : (res.items || []);
    render();
    hydrateRows();
  }

  async function hydrateRows(limit=4){
    const keys = all.map(w=>w.key).filter(Boolean);
    let i = 0;
    async function worker(){
      while (i < keys.length){
        const key = keys[i++];
        try{
          const wf = await getJSON(API_BASE + "?" + new URLSearchParams({ action:"get_workflow", key, _ts: Date.now() }).toString());
          mergeFullIntoList(wf);
          render();
        }catch(_){ /* ignore per-row failures */ }
      }
    }
    await Promise.all(Array.from({length:Math.min(limit,keys.length)}, worker));
  }

  function mergeFullIntoList(wf){
    const idx = all.findIndex(x => x.key === wf.key);
    if (idx < 0) return;
    const verNum = Number(wf.currentVersion || wf.version || 1);
    const classes = getAssignedClasses(wf);
    const effStatus = getEffectiveStatus(wf);
    all[idx] = {
      ...all[idx],
      name: wf.name ?? all[idx].name,
      key: wf.key ?? all[idx].key,
      version: verNum,
      currentVersion: verNum,
      status: effStatus,
      assignToClasses: classes,
      versions: wf.versions || all[idx].versions || null
    };
  }

  // --- helpers ---
  function statusPill(s){
    const v = String(s || "").toLowerCase();
    if (v === "published") return `<span class="pill pub">Published</span>`;
    if (v === "archived")  return `<span class="pill" style="border-color:#334155;color:#94a3b8">Archived</span>`;
    return `<span class="pill draft">Draft</span>`;
  }

  function coerceClassList(val){
    if (!val && val !== 0) return [];
    if (Array.isArray(val)){
      return val.map(it => {
        if (typeof it === "string") return it;
        if (!it || typeof it !== "object") return "";
        return it.name || it.label || it.key || "";
      }).filter(Boolean);
    }
    if (typeof val === "string"){
      const raw = val.trim();
      if (!raw) return [];
      return raw.split(/[;,]/g).map(s => s.trim()).filter(Boolean);
    }
    return [];
  }

  function getAssignedClasses(w){
    let classes =
      w.assignToClasses ?? w.assign_to_classes ??
      w.assignTo ?? w.assignedClasses ??
      w.assetClasses ?? w.classes ?? null;

    classes = coerceClassList(classes);
    if (classes.length) return classes;

    const meta = w.metadata || w.meta || null;
    if (meta){
      const m = coerceClassList(meta.assignToClasses ?? meta.assignTo ?? meta.classes);
      if (m.length) return m;
    }

    if (Array.isArray(w.versions) && w.versions.length){
      const verNum = Number(w.currentVersion || w.version || 1);
      const ver = w.versions.find(v => Number(v.version) === verNum) || w.versions[0];
      const vClasses =
        ver?.assignToClasses ?? ver?.assignTo ?? ver?.classes ?? ver?.metadata?.assignToClasses ?? [];
      return coerceClassList(vClasses);
    }
    return [];
  }

  function getEffectiveStatus(w){
    const root = (w.status || "").toString().toLowerCase();
    if (root) return root;
    if (Array.isArray(w.versions) && w.versions.length){
      const verNum = Number(w.currentVersion || w.version || 1);
      const ver = w.versions.find(v => Number(v.version) === verNum) || w.versions[0];
      return (ver?.status || "draft").toLowerCase();
    }
    return "draft";
  }

  // --- render ---
  function render(){
    const term = (q?.value || "").toLowerCase().trim();
    const filterStatus = (fStatus?.value || "").toLowerCase();

    const rows = all.filter(w => {
      const effStatus = getEffectiveStatus(w);
      if (filterStatus && effStatus !== filterStatus) return false;
      if (!term) return true;
      const s = `${w.name || ""} ${w.key || ""} ${w.description || ""}`;
      return s.toLowerCase().includes(term);
    });

    tbody.innerHTML = "";
    rows.forEach(w => {
      const tr = document.createElement("tr");
      const classes = getAssignedClasses(w);
      const status  = getEffectiveStatus(w);
      tr.innerHTML = `
        <td>
          <div style="display:flex;gap:6px;align-items:center">
            <span class="badge">WF</span>
            <div style="min-width:0">
              <div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(w.name || "Untitled")}</div>
              <div class="muted" style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(w.description || "")}</div>
            </div>
          </div>
        </td>
        <td class="mono">${esc(w.key || "")}</td>
        <td>${Number(w.version || w.currentVersion || 1)}</td>
        <td>${statusPill(status)}</td>
        <td class="muted">${classes.length ? classes.map(esc).join(", ") : ""}</td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="btn" data-view="${escAttr(w.key)}">View</button>
            <button class="btn btn-primary" data-edit="${escAttr(w.key)}">Edit</button>
            <button class="btn" data-dupe="${escAttr(w.key)}">Duplicate</button>
            ${status !== "archived"
              ? `<button class="btn" data-arch="${escAttr(w.key)}" title="Archive and preserve history">Archive</button>`
              : `<button class="btn" data-unarch="${escAttr(w.key)}" title="Restore from archive">Unarchive</button>`
            }
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });

    $$('button[data-view]').forEach(b => b.onclick = () => openView(b.dataset.view));
    $$('button[data-edit]').forEach(b => b.onclick = () => openEdit(b.dataset.edit));
    $$('button[data-dupe]').forEach(b => b.onclick = () => duplicateWorkflow(b.dataset.dupe));
    $$('button[data-arch]').forEach(b => b.onclick = () => archiveWorkflow(b.dataset.arch));
    $$('button[data-unarch]').forEach(b => b.onclick = () => unarchiveWorkflow(b.dataset.unarch));
  }

  // --- actions ---
  function openView(key){
    if (!window.InspectionBuilderDrawer){ alert("Drawer not loaded"); return; }
    window.InspectionBuilderDrawer.openView({ key });
  }

  function openEdit(key){
    if (!key) { return openNew(); }
    const v = Date.now();
    location.href = `inspection-builder.html?key=${encodeURIComponent(key)}&v=${v}`;
  }

  // NEW: In-memory draft — navigate only, don't persist yet.
  async function openNew(){
    const v = Date.now();
    location.href = `inspection-builder.html?new=1&v=${v}`;
  }

  async function duplicateWorkflow(key){
    try{
      const wf = await getJSON(API_BASE + "?" + new URLSearchParams({ action: "get_workflow", key }).toString());
      const now = Date.now();
      const newKey  = (wf.key ? `${wf.key}-copy-${now}` : `wf-copy-${now}`).toLowerCase();
      const newName = (wf.name ? `${wf.name} (Copy)` : "Untitled Copy");
      const payload = {
        key: newKey,
        name: newName,
        version: 1,
        status: "draft",
        steps: wf.steps || [],
        assignToClasses: (Array.isArray(wf.assignToClasses) ? wf.assignToClasses : [])
      };
      await postJSON(API_BASE + "?action=upsert_workflow", payload);
      await listWorkflows();
      openEdit(newKey);
    }catch(e){
      alert("Duplicate failed: " + (e?.message || e));
    }
  }

  async function archiveWorkflow(key){
    if (!key) return;
    if (!confirm("Archive this workflow?\n\nThis will make it read-only and hide it from default lists. History will be preserved.")) return;
    try{
      const wf = await getJSON(API_BASE + "?" + new URLSearchParams({ action: "get_workflow", key }).toString());

      const verNum = Number(wf.currentVersion || wf.version || 1);
      const ver = Array.isArray(wf.versions)
        ? (wf.versions.find(v => Number(v.version) === verNum) || wf.versions[0] || {})
        : {};

      const payload = {
        key,
        name: wf.name || "",
        version: verNum,
        status: "archived",
        steps: (ver.steps || wf.steps || []),
        assignToClasses: (ver.assignToClasses || wf.assignToClasses || [])
      };

      await postJSON(API_BASE + "?action=upsert_workflow", payload);
      try { await postJSON(API_BASE + "?action=archive_history", { key }); } catch (_) {}

      patchLocal(key, { status: "archived", assignToClasses: payload.assignToClasses, version: verNum, currentVersion: verNum });
      render();
      await listWorkflows();
    }catch(e){
      alert("Archive failed: " + (e?.message || e));
    }
  }

  async function unarchiveWorkflow(key){
    if (!key) return;
    try{
      await postJSON(API_BASE + "?action=upsert_workflow", { key, status: "draft" });
      patchLocal(key, { status: "draft" });
      render();
      await listWorkflows();
    }catch(e){
      alert("Unarchive failed: " + (e?.message || e));
    }
  }

  function patchLocal(key, patch){
    const i = all.findIndex(w => w.key === key);
    if (i >= 0) all[i] = { ...all[i], ...patch };
  }

  // --- events ---
  btnNew?.addEventListener("click", () => openNew());
  q?.addEventListener("input", render);
  fStatus?.addEventListener("change", render);

  // --- init ---
  listWorkflows().catch(e => alert(e?.message || String(e)));
})();
