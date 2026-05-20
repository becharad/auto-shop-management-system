/* ============================================================================
 * ReliaPro — inspection-runner.js
 * Runner + Saver for inspections (uploads, previews, manage/remove)
 *
 * • Mirrors asset drawer upload pattern:
 *   - FormData → ${API}/upload.php with assetId, executionId, idx, kind
 *   - Server returns [{ uri|url|fileUrl, name, type, size, … }] (see upload.php)
 * • Explicit “Browse” (choose files) vs “Upload” (send to server)
 * • Local preview of pending selection (images/video/audio + generic files)
 * • Manage already-uploaded files per step (remove from results)
 * • Persists { captured: { files:[…] } } (keeps { value: … } if earlier shape)
 *
 * Endpoints used (unchanged):
 *   GET  ${API}/inspections.php?action=get_workflow&key=…
 *   GET  ${API}/inspections.php?action=get_execution&id=…
 *   POST ${API}/inspections.php?action=create_execution
 *   POST ${API}/inspections.php?action=save_step
 *   POST ${API}/upload.php
 * ========================================================================== */
(function(){
  "use strict";
  if (window.Inspector) return; window.Inspector = true;

  var API     = (typeof window.API !== "undefined" ? window.API : "/api");
  var INS_API = API + "/inspections.php";
  var UP_API  = API + "/upload.php";

  var qs = new URLSearchParams(location.search);
  var assetId     = qs.get("assetId") || "";
  var assetClass  = qs.get("assetClass") || "";
  var workflowKey = qs.get("workflow") || "";
  var execId      = qs.get("exec") || qs.get("executionId") || "";

  function $q(sel){ return document.querySelector(sel); }
  function $div(cls, html){ var d=document.createElement("div"); if(cls) d.className=cls; if(html!=null) d.innerHTML=html; return d; }
  function esc(s){ return String(s??"").replace(/[&<>"]/g,c=>({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
  function toRelia(u){ if(!u) return ""; u=String(u); if (u.startsWith("/uploads/")) return "/reliapro"+u; return u; }

  // Per-step local state (uploaded files + pending selection)
  var stepState = new Map(); // key: stepIdx -> { uploaded:[], pending:File[] }

  function stateFor(idx){
    var s = stepState.get(idx);
    if (!s){ s = { uploaded:[], pending:[] }; stepState.set(idx, s); }
    return s;
  }

  // -------------- HTTP helpers --------------
  async function getJSON(url){
    var res = await fetch(url, { cache:"no-store" });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }
  async function postJSON(url, body){
    var res = await fetch(url, {
      method:"POST", headers:{ "Content-Type":"application/json","Accept":"application/json" },
      body: JSON.stringify(body||{}), cache:"no-store"
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  async function ensureExecution(){
    if (execId) {
      const ex = await getJSON(INS_API + "?action=get_execution&id=" + encodeURIComponent(execId) + "&_ts=" + Date.now());
      // seed uploaded state from existing responses
      try{
        const ver = ex.workflowVersion || ex.version || 1;
        const steps = (ex.responses||[]); // array of { idx, captured:{files:[]}, value:... }
        steps.forEach(function(r){
          if (!r || typeof r.idx !== "number") return;
          const st = stateFor(r.idx);
          const files = (r.captured && Array.isArray(r.captured.files)) ? r.captured.files : [];
          st.uploaded = files.map(normalizeUpload);
        });
      }catch(_){}
      return ex;
    }
    if (!assetId || !workflowKey) throw new Error("assetId and workflow are required");
    var created = await postJSON(INS_API + "?action=create_execution", {
      assetId: assetId,
      assetClass: assetClass,
      workflowKey: workflowKey,
      startedBy: "user"
    });
    if (!created || !created.execution || !created.execution.id) throw new Error("Malformed create_execution");
    execId = created.execution.id;
    return created.execution;
  }

  async function loadWorkflow(key){
    return getJSON(INS_API + "?action=get_workflow&key=" + encodeURIComponent(key));
  }

  // -------------- Uploads (same pattern as asset drawer & upload.php) --------------
  async function uploadStepFiles(executionId, idx, files, kind){
    if (!files || !files.length) return [];
    var fd = new FormData();
    fd.append("executionId", executionId);
    fd.append("assetId", assetId || "");
    fd.append("idx", String(idx));
    if (kind) fd.append("kind", kind); // image | video | audio | file (generic)
    Array.from(files).forEach(function(f){ fd.append("files[]", f, f.name); });

    var res = await fetch(UP_API, { method:"POST", body: fd });
    if (!res.ok) throw new Error(await res.text());
    var arr = await res.json();
    if (!Array.isArray(arr)) return [];
    return arr.map(normalizeUpload);
  }

  function normalizeUpload(x){
    var u = x.uri || x.url || x.fileUrl || "";
    u = toRelia(u) || u;
    return {
      attachmentId: x.attachmentId || x.id || null,
      uri: u, url: u, fileUrl: u,
      name: x.name || "",
      type: x.type || "",
      size: (typeof x.size === "number" ? x.size : null),
      idx: (x.idx!=null? x.idx : null),
      kind: x.kind || null
    };
  }

  // -------------- UI helpers --------------
  function mediaThumbFor(fileObj){
    var src = fileObj && (fileObj.uri||fileObj.url||fileObj.fileUrl)||"";
    var type = (fileObj.type||"").toLowerCase();
    var name = (fileObj.name||"").toLowerCase();

    if (!src) {
      var span = document.createElement("span");
      span.textContent = fileObj.name || "(file)";
      return span;
    }
    if (type.startsWith("image/") || /\.(jpg|jpeg|png|gif|webp|bmp)$/i.test(name)) {
      var img = new Image(); img.src = src; img.style.width="100%"; img.style.borderRadius="8px"; return img;
    }
    if (type.startsWith("video/") || /\.(mp4|webm|ogg|mov|m4v)$/i.test(name)) {
      var v = document.createElement("video"); v.src = src; v.controls=true; v.playsInline=true; v.style.width="100%"; v.style.borderRadius="8px"; return v;
    }
    if (type.startsWith("audio/") || /\.(mp3|wav|ogg|m4a|aac)$/i.test(name)) {
      var a = document.createElement("audio"); a.src = src; a.controls=true; return a;
    }
    var aTag = document.createElement("a"); aTag.href = src; aTag.target="_blank"; aTag.rel="noopener"; aTag.textContent = fileObj.name || "file";
    return aTag;
  }

  function renderFileGrid(files, onRemove){
    var grid = document.createElement("div");
    grid.style.display="grid";
    grid.style.gridTemplateColumns="repeat(auto-fill,minmax(160px,1fr))";
    grid.style.gap="10px";
    files.forEach(function(f, i){
      var cell = document.createElement("div");
      cell.style.border="1px solid #21304a";
      cell.style.borderRadius="12px";
      cell.style.padding="8px";
      cell.style.background="#0f1b30";
      var m = mediaThumbFor(f);
      var bar = document.createElement("div");
      bar.style.display="flex"; bar.style.justifyContent="space-between"; bar.style.alignItems="center"; bar.style.gap="8px"; bar.style.marginTop="6px";
      var name = document.createElement("div");
      name.style.fontSize="12px"; name.style.color="#9bb3d3"; name.style.overflow="hidden"; name.style.textOverflow="ellipsis"; name.style.whiteSpace="nowrap";
      name.title = f.name || "";
      name.textContent = (f.name||"").slice(0,60);
      var del = document.createElement("button");
      del.className="btn"; del.textContent="Remove";
      del.onclick = function(){ onRemove(i,f); };
      bar.appendChild(name); bar.appendChild(del);
      cell.appendChild(m); cell.appendChild(bar);
      grid.appendChild(cell);
    });
    return grid;
  }

  // -------------- Step rendering --------------
  function renderStep(s, existingCaptured){
    var card = $div("card vstack"); card.dataset.idx = String(s.idx||0);
    card.appendChild($div("h4", s.title ? esc(s.title) : "Step"));

    var cfg = s.config || {};

    if (s.type === "instruction"){
      if (cfg.text) card.appendChild($div("muted", esc(cfg.text)));
      if (Array.isArray(cfg.referenceMedia)){
        cfg.referenceMedia.forEach(function(m){
          if (!m || !m.uri) return;
          if (m.kind === "image"){
            var im = new Image(); im.src = m.uri; im.style.maxWidth="100%"; card.appendChild(im);
          } else if (m.kind === "video"){
            var v = document.createElement("video"); v.controls = true; v.playsInline = true; v.src = m.uri; v.style.maxWidth="100%"; card.appendChild(v);
          } else if (m.kind === "audio"){
            var a = document.createElement("audio"); a.controls = true; a.src = m.uri; card.appendChild(a);
          }
        });
      }
      return card;
    }

    if (s.type === "question_text"){
      var el = cfg.multiline ? document.createElement("textarea") : document.createElement("input");
      if (!cfg.multiline) el.type="text";
      el.className = "input"; el.placeholder = cfg.placeholder || "";
      if (existingCaptured?.text) el.value = String(existingCaptured.text||"");
      card.appendChild(el);
      return card;
    }

    if (s.type === "question_number"){
      var n = document.createElement("input"); n.type="number"; n.className="input";
      if (typeof cfg.min === "number")  n.min  = String(cfg.min);
      if (typeof cfg.max === "number")  n.max  = String(cfg.max);
      if (typeof cfg.step === "number") n.step = String(cfg.step);
      if (typeof existingCaptured?.number === "number") n.value = String(existingCaptured.number);
      card.appendChild(n);
      return card;
    }

    if (s.type === "question_choice_single"){
      (cfg.options||[]).forEach(function(o){
        var row = $div("hstack");
        var r = document.createElement("input"); r.type="radio"; r.name="q"+(s.idx||0); r.value=o.value;
        var lb = document.createElement("label"); lb.textContent = o.label || o.value;
        if (existingCaptured?.single === o.value) r.checked = true;
        row.appendChild(r); row.appendChild(lb); card.appendChild(row);
      });
      return card;
    }

    if (s.type === "question_choice_multi"){
      (cfg.options||[]).forEach(function(o, i){
        var row = $div("hstack");
        var c = document.createElement("input"); c.type="checkbox"; c.value=o.value; c.setAttribute("data-prop", String(i));
        var lb = document.createElement("label"); lb.textContent = o.label || o.value;
        if (Array.isArray(existingCaptured?.multi) && existingCaptured.multi.includes(o.value)) c.checked = true;
        row.appendChild(c); row.appendChild(lb); card.appendChild(row);
      });
      return card;
    }

    // --- Capture: photo/video/audio (and generic files) with Browse vs Upload ---
    if (s.type === "capture_photo" || s.type === "capture_video" || s.type === "capture_audio" || s.type === "capture_file"){
      var idx = Number(s.idx||0);
      var st = stateFor(idx);

      // seed from existing captured for this step
      if (Array.isArray(existingCaptured?.files) && !st._seeded){
        st.uploaded = existingCaptured.files.map(normalizeUpload);
        st._seeded = true;
      }

      var acc = (s.type === "capture_photo") ? "image/*" :
                (s.type === "capture_video") ? "video/*" :
                (s.type === "capture_audio") ? "audio/*" : "*/*";
      var kind = (s.type === "capture_photo") ? "image" :
                 (s.type === "capture_video") ? "video" :
                 (s.type === "capture_audio") ? "audio" : "file";

      var pick = document.createElement("input"); pick.type="file"; pick.accept=acc; if (cfg.multiple) pick.multiple = true;
      pick.style.display="none"; // use explicit “Browse” button instead
      var pendingWrap = $div("", "<div class='muted' style='font-size:12px'>No files selected.</div>");
      var uploadedWrap = $div("", "");

      var row = document.createElement("div");
      row.style.display="flex"; row.style.gap="8px"; row.style.flexWrap="wrap";
      var btnBrowse = document.createElement("button"); btnBrowse.className="btn"; btnBrowse.textContent="Browse…";
      var btnUpload = document.createElement("button"); btnUpload.className="btn btn-primary"; btnUpload.textContent="Upload selected";
      btnUpload.disabled = true;

      btnBrowse.onclick = function(){ pick.click(); };
      pick.addEventListener("change", function(){
        st.pending = Array.from(pick.files||[]);
        btnUpload.disabled = !st.pending.length;
        renderPending();
      });
      btnUpload.onclick = async function(){
        if (!st.pending.length) return;
        btnUpload.disabled = true;
        try{
          const uploaded = await uploadStepFiles(execId, idx, st.pending, kind);
          st.uploaded = st.uploaded.concat(uploaded);
          st.pending = [];
          pick.value = ""; // reset chooser
          await saveFilesOnly(idx, st.uploaded); // immediate persist to keep continuity
          renderPending(); renderUploaded();
          toast("Uploaded");
        }catch(e){
          console.error("[upload]", e); alert("Upload failed");
        }finally{
          btnUpload.disabled = false;
        }
      };

      row.appendChild(btnBrowse); row.appendChild(btnUpload);
      card.appendChild(row);
      card.appendChild(pick);

      card.appendChild($div("muted", "<strong>Selected (not uploaded)</strong>"));
      card.appendChild(pendingWrap);

      card.appendChild($div("muted", "<strong>Uploaded</strong>"));
      card.appendChild(uploadedWrap);

      function renderPending(){
        pendingWrap.innerHTML = "";
        if (!st.pending.length){
          pendingWrap.innerHTML = "<div class='muted' style='font-size:12px'>No files selected.</div>";
          return;
        }
        // local previews for pending
        var previews = st.pending.map(function(file){
          var faux = { name:file.name, type:file.type, fileUrl: URL.createObjectURL(file) };
          return faux;
        });
        var grid = renderFileGrid(previews, function(i){ st.pending.splice(i,1); renderPending(); btnUpload.disabled=!st.pending.length; });
        pendingWrap.appendChild(grid);
      }

      function renderUploaded(){
        uploadedWrap.innerHTML = "";
        if (!st.uploaded.length){
          uploadedWrap.innerHTML = "<div class='muted' style='font-size:12px'>No uploaded files.</div>";
          return;
        }
        var grid = renderFileGrid(st.uploaded, async function(i){
          // remove & persist (soft-delete: unreference from captured.files)
          st.uploaded.splice(i,1);
          await saveFilesOnly(idx, st.uploaded);
          renderUploaded();
        });
        uploadedWrap.appendChild(grid);
      }

      renderPending(); renderUploaded();
      return card;
    }

    // Fallback
    card.appendChild($div("muted", "Unsupported type: " + s.type));
    return card;
  }

  // -------------- Save helpers --------------
  function seqMetaFromDef(stepDef, i){
    if (!stepDef) return { id:null, label:null };
    var pools = [];
    if (Array.isArray(stepDef.items)) pools.push(stepDef.items);
    if (Array.isArray(stepDef.sequence)) pools.push(stepDef.sequence);
    if (stepDef.options && Array.isArray(stepDef.options.items)) pools.push(stepDef.options.items);
    if (stepDef.config && Array.isArray(stepDef.config.steps)) pools.push(stepDef.config.steps);
    for (var p=0;p<pools.length;p++){
      var arr=pools[p]; if (arr && arr[i]){
        var it = arr[i];
        return { id: it.id||it.key||null, label: it.label||it.title||it.name||it.text||null };
      }
    }
    return { id:null, label:null };
  }
  function pickFieldMeta(s){
    var fieldKey   = s.key || s.name || s.id || null;
    var fieldLabel = s.label || s.title || s.name || null;
    var prompt     = s.prompt || s.question || (s.config && s.config.prompt) || fieldLabel || null;
    return { fieldKey, fieldLabel, prompt };
  }

  async function saveFilesOnly(idx, files){
    // Persist only captured.files for this step; keep metadata for rich viewer
    const exec = await getJSON(INS_API + "?action=get_execution&id=" + encodeURIComponent(execId) + "&_ts=" + Date.now());
    const verNum = Number(exec.workflowVersion || exec.version || 1);
    // send minimal payload
    await postJSON(INS_API + "?action=save_step", {
      id: execId, idx: Number(idx),
      captured: { files: files },
      // enrich meta for viewer (back-compat tolerant)
      fieldKey: null, fieldLabel: null, prompt: null, version: verNum
    });
  }

  async function persistOne(exec, ver, card){
    var idx = Number(card.dataset.idx||"0");
    var s = (ver.steps||[]).find(function(x){ return Number(x.idx||0)===idx; }) || null;
    var captured = null;

    if (s && s.type === "question_text"){
      var el = card.querySelector("textarea, input[type='text']");
      captured = { text: el ? el.value : "" };

    } else if (s && s.type === "question_number"){
      var n = card.querySelector("input[type='number']");
      captured = { number: n && n.value !== "" ? Number(n.value) : null };

    } else if (s && s.type === "question_choice_single"){
      var r = card.querySelector("input[type='radio']:checked");
      captured = { single: r ? r.value : null };

    } else if (s && s.type === "question_choice_multi"){
      var checks = Array.from(card.querySelectorAll("input[type='checkbox'][data-prop]"));
      captured = { multi: checks.filter(function(c){return c.checked;}).map(function(c){return c.value;}) };

    } else if (s && (s.type === "capture_photo" || s.type === "capture_video" || s.type === "capture_audio" || s.type === "capture_file")){
      // Files are uploaded explicitly via Upload button; persist whatever is in state
      var st = stateFor(idx);
      captured = { files: Array.isArray(st.uploaded) ? st.uploaded : [] };

    } else {
      captured = {};
    }

    var meta = pickFieldMeta(s);

    return postJSON(INS_API + "?action=save_step", {
      id: exec.id,
      idx: idx,
      captured: captured,
      // keep value for back-compat if useful
      value: captured,
      fieldKey: meta.fieldKey,
      fieldLabel: meta.fieldLabel,
      prompt: meta.prompt,
      version: Number(exec.workflowVersion || exec.version || 1)
    });
  }

  // -------------- Boot --------------
  async function main(){
    try{
      const exec = await ensureExecution();
      const wf   = await loadWorkflow(exec.workflowKey || workflowKey);
      const ver  = wf && (Array.isArray(wf.versions) ? (wf.versions.find(v=>Number(v.version)===Number(exec.workflowVersion||wf.currentVersion||wf.version||1)) || wf.versions[0]) : wf);

      // render steps w/ any existing captured
      var host = $q("#stepsHost") || document.body;
      host.innerHTML = "";
      (ver.steps||[]).forEach(function(step){
        var existing = (exec.responses||[]).find(r => Number(r.idx||-1) === Number(step.idx||-2))?.captured || null;
        host.appendChild(renderStep(step, existing));
      });

      // wire Save / Submit buttons if present
      var btnSave   = $q("#btnSaveInspection");
      var btnSubmit = $q("#btnSubmitInspection");

      async function saveAll(){
        const ex = await getJSON(INS_API + "?action=get_execution&id=" + encodeURIComponent(execId) + "&_ts=" + Date.now());
        const version = Number(ex.workflowVersion || ex.version || 1);
        const cards = Array.from(host.querySelectorAll("[data-idx]"));
        for (let i=0;i<cards.length;i++){ await persistOne(ex, ver, cards[i]); }
        toast("Saved");
        return { ex, version };
      }

      btnSave && (btnSave.onclick = saveAll);

      btnSubmit && (btnSubmit.onclick = async function(){
        await saveAll();
        await postJSON(INS_API + "?action=submit_execution", { id: execId });
        toast("Submitted");
        // optional: navigate or close
      });

    }catch(e){
      console.error("[inspection-runner] boot error", e);
      alert("Failed to start inspection");
    }
  }

  function toast(msg){
    let t = document.getElementById('toast');
    if (!t){
      t = document.createElement('div'); t.id='toast';
      t.style.cssText='position:fixed;left:50%;bottom:28px;transform:translateX(-50%);background:#0f1b30;border:1px solid #21304a;padding:10px 14px;border-radius:10px;color:#e6f0ff;z-index:99999;transition:opacity .2s';
      document.body.appendChild(t);
    }
    t.textContent = msg; t.style.opacity='1'; setTimeout(()=>{ t.style.opacity='0'; }, 1600);
  }

  // kick
  main();
})();
