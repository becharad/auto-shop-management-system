/* Workflow Builder — v7
   - Supports "new mode" (no ?key -> in-memory draft, no alert)
   - First Save creates the record (generates unique key from Name)
   - Allows saving a Draft with zero steps; require steps only when publishing
*/
(function(){
  "use strict";

  const API_BASE = (typeof API !== "undefined" ? API : "/api") + "/inspections.php";
  const $  = (q, r=document)=>r.querySelector(q);
  const $$ = (q, r=document)=>Array.from(r.querySelectorAll(q));
  const QS = new URLSearchParams(location.search);

  // --- State ---
  const state = {
    key: "", name: "", assignTo: [],
    steps: [], currentVersion: 1, status: "draft",
    dirty:false
  };
  let originalSnapshot = null;
  let isNew = false;

  // --- API ---
  async function apiGet(params){
    const url = API_BASE + "?" + new URLSearchParams(params).toString();
    const res = await fetch(url, { cache:"no-store" });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }
  async function apiPost(action, body){
    const res = await fetch(API_BASE + "?action=" + encodeURIComponent(action), {
      method:"POST", headers:{ "Content-Type":"application/json" }, body: JSON.stringify(body || {}), cache:'no-store'
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  // --- Elements ---
  const wfName     = $("#wfName");
  const statusBtn  = $("#statusBtn");
  const statusTxt  = $("#statusTxt");
  const statusDot  = $("#statusDot");
  const statusMenu = $("#statusMenu");
  const stepsEl    = $("#steps");
  const wfKeyView  = $("#wfKeyView");
  const btnSave    = $("#btnSave");
  const btnCancel  = $("#btnCancel");

  // --- Status dropdown ---
  statusBtn?.addEventListener("click", ()=> statusMenu?.classList.toggle("show"));
  document.addEventListener("click", (e)=>{
    if (statusBtn && !statusBtn.contains(e.target)) statusMenu?.classList.remove("show");
  });
  statusMenu?.addEventListener("click", (e)=>{
    const item = e.target.closest(".status-item");
    if (!item) return;
    setStatus(item.dataset.status);
    statusMenu?.classList.remove("show");
  });

  function setStatus(s){
    state.status = s || "draft"; markDirty();
    if (statusTxt) statusTxt.textContent = cap(state.status);
    if (statusDot){
      statusDot.className = state.status === "published" ? "pub" : state.status === "archived" ? "arch" : "draft";
      statusDot.textContent = "●";
    }
  }
  function cap(s){ return String(s||"").replace(/^\w/, c=>c.toUpperCase()); }

  // --- Name / key auto ---
  wfName?.addEventListener("input", ()=>{
    state.name = wfName.value.trim(); markDirty();
    // If no key yet, keep an auto key preview for the user
    if (!state.key){
      state.key = slugify(state.name);
      if (wfKeyView) wfKeyView.textContent = state.key ? `Key: ${state.key}` : "";
    }
  });

  // --- Palette add (if palette exists in this build) ---
  $$("[data-add]").forEach(el=> el.addEventListener("click", ()=> addStep(el.dataset.add)));

  // --- Toolbar ---
  btnSave?.addEventListener("click", saveWorkflow);
  btnCancel?.addEventListener("click", ()=>{
    if (!state.dirty){ navigateAway(); return; }
    if (confirm("Discard all changes?")){
      if (originalSnapshot){ loadFromSnapshot(originalSnapshot); render(false); }
      state.dirty=false; navigateAway();
    }
  });

  // --- Steps ---
  function nextIdx(){ return (state.steps.length ? Math.max(...state.steps.map(s=>s.idx||0)) : 0) + 1; }
  function addStep(type){
    const tpl = library().find(x=>x.type===type); if (!tpl) return;
    const s = deepClone(tpl); s.idx = nextIdx();
    state.steps.push(s); markDirty(); render();
    // Optional: open drawer if present
    if (window.StepEditorDrawer){
      StepEditorDrawer.open({ step: deepClone(s) }, {
        title: s.title || titleForType(s.type),
        onSave: (updated)=>{
          const i = state.steps.findIndex(x=>x.idx===s.idx);
          if (i>=0){ state.steps[i] = updated; state.steps[i].idx = s.idx; }
          markDirty(); render(false);
        }
      });
    }
  }
  function library(){
    return [
      { type:"instruction",           title:"Instruction",    required:false, config:{ text:"", referenceMedia:[] } },
      { type:"question_text",         title:"Text question",  required:false, config:{ placeholder:"", multiline:true } },
      { type:"question_number",       title:"Number question",required:false, config:{ min:null, max:null, step:1 } },
      { type:"question_choice_single",title:"Single choice",  required:false, config:{ options:[{label:"Option A", value:"A"}] } },
      { type:"question_choice_multi", title:"Multi choice",   required:false, config:{ options:[{label:"Option A", value:"A"}] } },
      { type:"capture_photo",         title:"Capture photo",  required:true,  config:{ multiple:false } },
      { type:"capture_video",         title:"Capture video",  required:false, config:{ multiple:false } },
      { type:"capture_audio",         title:"Capture audio",  required:false, config:{ multiple:false } },
      { type:"sequence",              title:"Checklist",      required:false, config:{ steps:[{text:""}] } }
    ];
  }

  // --- Save ---
  function payload(){
    renumber();
    return {
      key: state.key,
      name: state.name,
      version: state.currentVersion || 1,
      status: state.status, // draft | published | archived
      steps: state.steps,
      assignToClasses: state.assignTo   // keep field for compatibility
    };
  }

  async function ensureUniqueKey(k){
    const base = k || slugify(state.name);
    if (!base) return "";
    try{
      const r = await apiGet({ action:"get_workflow", key: base });
      if (r && r.key){ return `${base}-${Date.now()}`; }
    }catch(_){ /* not found -> ok */ }
    return base;
  }

  async function saveWorkflow(){
    const errs = [];
    if (!state.name.trim()) errs.push("Workflow name is required");
    if (!state.key.trim())  state.key = slugify(state.name);
    if (!state.key.trim())  errs.push("Key is required (enter a Name to auto-generate)");
    if (/[^a-z0-9\-]/.test(state.key)) errs.push("Key must be lowercase letters, numbers, dashes");
    if (/--|^-|-$/.test(state.key))     errs.push("Key cannot start/end with '-' or contain consecutive '-'");

    // Allow saving drafts without steps, require steps only when publishing
    if (state.status === "published" && state.steps.length === 0){
      errs.push("Add at least one step before publishing");
    }
    if (errs.length){ alert("Please fix:\n- " + errs.join("\n- ")); return; }

    // Unique key on first save (new mode)
    if (isNew){
      state.key = await ensureUniqueKey(state.key);
      if (wfKeyView) wfKeyView.textContent = state.key ? `Key: ${state.key}` : "";
    }

    // Version handling
    if (state.status === "published" && originalSnapshot?.status === "published"){
      state.currentVersion = Math.max(1, (state.currentVersion||1) + 1);
    } else if (!state.currentVersion) {
      state.currentVersion = 1;
    }

    await apiPost("upsert_workflow", payload());
    originalSnapshot = snapshot();
    state.dirty = false;
    toast("Saved");

    // If new, normalize URL to ?key=...
    if (isNew){
      isNew = false;
      const url = `inspection-builder.html?key=${encodeURIComponent(state.key)}`;
      history.replaceState({}, "", url);
    }
  }

  // --- Util ---
  function snapshot(){ return JSON.parse(JSON.stringify({
    key:state.key, name:state.name, assignTo:state.assignTo, steps:state.steps,
    currentVersion:state.currentVersion, status:state.status
  })); }
  function loadFromSnapshot(s){
    state.key=s.key; state.name=s.name; state.assignTo=s.assignTo; state.steps=s.steps;
    state.currentVersion=s.currentVersion; state.status=s.status;
  }
  function markDirty(){ state.dirty = true; }
  function slugify(s){
    return String(s||"")
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g,'')
      .replace(/[^a-z0-9]+/g,'-')
      .replace(/^-+|-+$/g,'')
      .replace(/-{2,}/g,'-');
  }
  function deepClone(o){ return JSON.parse(JSON.stringify(o)); }
  function esc(s){ return String(s??"").replace(/[&<>"]/g,c=>({ "&":"&amp;","<":"&lt;","&gt;":"&gt;","\"":"&quot;" }[c])); }
  function titleForType(t){
    const m = { instruction:"Instruction", question_text:"Text question", question_number:"Number question",
      question_choice_single:"Single choice", question_choice_multi:"Multi choice",
      capture_photo:"Capture photo", capture_video:"Capture video", capture_audio:"Capture audio",
      sequence:"Checklist" };
    return m[t] || t;
  }
  function toast(msg){
    let t = document.getElementById("toast");
    if (!t){
      t = document.createElement("div"); t.id="toast";
      t.style.cssText = "position:fixed;left:50%;bottom:28px;transform:translateX(-50%);background:#0f1b30;border:1px solid var(--border);padding:10px 14px;border-radius:10px;color:#e6f0ff;z-index:99999;transition:opacity .2s";
      document.body.appendChild(t);
    }
    t.textContent = msg; t.style.opacity='1'; setTimeout(()=>{ t.style.opacity='0'; }, 1500);
  }
  function navigateAway(){
    // Default: go back to manager if available
    if (document.referrer && /inspection-manager\.html/.test(document.referrer)){
      location.href = "inspection-manager.html";
    } else {
      history.back();
    }
  }
  function renumber(){ state.steps.forEach((s,i)=> s.idx = i+1); }

  function render(){
    if (wfName) wfName.value = state.name || "";
    if (wfKeyView) wfKeyView.textContent = state.key ? `Key: ${state.key}` : "";
    setStatus(state.status || "draft");

    stepsEl && (stepsEl.innerHTML = "");
    state.steps.forEach(s=>{
      const row = document.createElement("div");
      row.className = "step-card"; row.dataset.idx = String(s.idx || 0);
      row.innerHTML = `
        <div class="drag" title="Drag to reorder">↕</div>
        <div style="flex:1;min-width:0">
          <div class="step-title">${esc(s.title || titleForType(s.type))}</div>
          <div class="muted">${s.type}${s.required ? " • required" : ""}</div>
        </div>
        <div class="row">
          <button class="btn" data-act="edit">Edit</button>
          <button class="btn" data-act="dup">Duplicate</button>
          <button class="btn danger" data-act="del">Delete</button>
        </div>`;
      row.addEventListener("click", (e)=>{
        const act = e.target.closest("[data-act]");
        if (!act) return;
        const a = act.getAttribute("data-act");
        if (a === "edit" && window.StepEditorDrawer){ 
          StepEditorDrawer.open({ step: deepClone(s) }, {
            title: s.title || titleForType(s.type),
            onSave: (updated)=>{
              const i = state.steps.findIndex(x=>x.idx===s.idx);
              if (i>=0){ state.steps[i] = updated; state.steps[i].idx = s.idx; }
              markDirty(); render(false);
            }
          });
        }
        if (a === "dup"){ const c = deepClone(s); c.idx = nextIdx(); c.title = (c.title||titleForType(c.type)) + " (Copy)"; state.steps.push(c); markDirty(); render(false); }
        if (a === "del"){ if (confirm("Delete this step?")){ state.steps = state.steps.filter(x=>x.idx!==s.idx); renumber(); markDirty(); render(false); } }
      });
      stepsEl && stepsEl.appendChild(row);
    });
  }

  // --- Init ---
  (async function init(){
    const key = (QS.get("key") || "").trim();
    const version = QS.get("version");

    // New mode if no key or ?new=1
    isNew = QS.has("new") || !key;
    if (isNew){
      state.key = "";
      state.name = "";
      state.currentVersion = 1;
      state.status = "draft";
      state.assignTo = [];
      state.steps = [];
      originalSnapshot = null;
      render();
      return;
    }

    // Existing workflow
    const wf = await apiGet(version != null
      ? { action:"get_workflow", key, version }
      : { action:"get_workflow", key });

    const currentVer = Number(version || wf.version || wf.currentVersion || 1);
    const ver = (wf.versions || []).find(v=>Number(v.version)===currentVer)
            || (wf.versions || [])[0]
            || { status: wf.status || "draft", steps: wf.steps||[], assignToClasses: wf.assignToClasses||[] };

    state.key = wf.key || key;
    state.name = wf.name || "";
    state.currentVersion = currentVer;
    state.status = ver.status || wf.status || "draft";
    state.assignTo = ver.assignToClasses || wf.assignToClasses || [];
    state.steps = Array.isArray(ver.steps) ? ver.steps.slice() : (wf.steps || []);

    originalSnapshot = snapshot();

    render();
  })();

})();
