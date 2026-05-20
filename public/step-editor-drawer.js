// Drawer for editing a single workflow step (Save / Cancel).
// Keeps styling consistent with other drawers.
(function(){
  "use strict";
  if (window.StepEditorDrawer) return;

  function injectStyles(){
    if (document.getElementById("sed-styles")) return;
    const s = document.createElement("style");
    s.id = "sed-styles";
    s.textContent = `
      .sed-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.35);backdrop-filter:blur(2px);
        display:flex;justify-content:flex-end;z-index:9998;opacity:0;transition:opacity .12s ease}
      .sed-backdrop.sed-show{opacity:1}
      .sed{width:min(560px,100%);height:100%;background:#0b1222;color:#e6f0ff;display:flex;flex-direction:column;
        box-shadow:-8px 0 24px rgba(0,0,0,.4);transform:translateX(4%);transition:transform .12s ease}
      .sed-show .sed{transform:translateX(0)}
      .sed-h{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid #21304a;background:#0b1222}
      .sed-title{font-weight:700;font-size:16px}
      .sed-btn{border:1px solid #21304a;background:#0f1b30;color:#e6f0ff;padding:8px 12px;border-radius:10px;cursor:pointer}
      .sed-btn.primary{background:linear-gradient(135deg,#4ea1ff,#2563eb);border-color:transparent;color:#001a33}
      .sed-btn:active{transform:translateY(1px)}
      .sed-body{padding:14px;overflow:auto;display:flex;flex-direction:column;gap:10px}
      .row{display:grid;grid-template-columns:120px 1fr;gap:8px;align-items:center}
      .input,.select,textarea{width:100%;background:#0f1b30;color:#e6f0ff;border:1px solid #21304a;border-radius:10px;padding:8px}
      .muted{color:#9bb3d3;font-size:12px}
      @media (max-width:480px){ .row{grid-template-columns:1fr} }
      body.modal-lock{overflow:hidden}
    `;
    document.head.appendChild(s);
  }

  let _scrollY = 0;
  function lock(){ _scrollY = window.scrollY||0; document.body.classList.add('modal-lock'); document.body.style.top=`-${_scrollY}px`; document.body.style.position='fixed'; document.body.style.width='100%'; }
  function unlock(){ document.body.classList.remove('modal-lock'); document.body.style.position=''; document.body.style.top=''; document.body.style.width=''; window.scrollTo(0,_scrollY||0); }

  function esc(s){ return String(s??"").replace(/[&<>"]/g,c=>({ "&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;" }[c])); }

  function base(title){
    injectStyles();
    const back = document.createElement("div"); back.className="sed-backdrop";
    const panel = document.createElement("div"); panel.className="sed"; panel.setAttribute("role","dialog"); panel.setAttribute("aria-modal","true");
    panel.innerHTML = `
      <div class="sed-h">
        <div class="sed-title">${esc(title||"Step")}</div>
        <div class="row" style="display:flex;gap:8px">
          <button class="sed-btn" data-cancel type="button">Cancel</button>
          <button class="sed-btn primary" data-save type="button">Save</button>
        </div>
      </div>
      <div class="sed-body"></div>
    `;
    back.appendChild(panel);

    const body = panel.querySelector(".sed-body");
    const btnCancel = panel.querySelector("[data-cancel]");
    const btnSave   = panel.querySelector("[data-save]");

    function close(){
      back.classList.remove("sed-show");
      setTimeout(()=>{ try{ back.remove(); }catch{} unlock(); document.removeEventListener('keydown', onKey); }, 140);
    }
    const onKey = (e)=>{ if (e.key==='Escape') close(); };

    back.addEventListener("click", (e)=>{ if (e.target===back) close(); });
    document.addEventListener("keydown", onKey);

    document.body.appendChild(back);
    lock(); requestAnimationFrame(()=> back.classList.add("sed-show"));

    return { back, body, btnCancel, btnSave, close };
  }

  function paintForm(step, body){
    body.innerHTML = "";
    // Common fields
    body.insertAdjacentHTML("beforeend", `
      <div class="row"><div class="muted">Type</div><div class="muted">${esc(step.type)}</div></div>
      <div class="row"><div class="muted">Title</div><div><input id="pTitle" class="input" value="${esc(step.title||"")}" placeholder="${esc(step.type)}"></div></div>
      <div class="row"><div class="muted">Required</div><div><label style="display:inline-flex;gap:8px;align-items:center"><input id="pReq" type="checkbox" ${step.required?"checked":""}> <span class="muted">Required</span></label></div></div>
      <div id="typeFields" class="stack"></div>
    `);
    const tf = body.querySelector("#typeFields");

    // Type-specific
    if (step.type === "instruction"){
      tf.innerHTML = `
        <div class="row"><div class="muted">Instruction</div><div><textarea id="pText" rows="4" class="input" placeholder="What should the technician do?">${esc(step.config?.text||"")}</textarea></div></div>
        <div class="row"><div class="muted">Reference media</div><div><textarea id="pMedia" rows="3" class="input" placeholder="https://...\nhttps://...">${(step.config?.referenceMedia||[]).map(m=>m.uri).join("\n")}</textarea><div class="muted">Image/video URLs, one per line</div></div></div>
      `;
    }

    if (step.type === "question_text"){
      tf.innerHTML = `
        <div class="row"><div class="muted">Placeholder</div><div><input id="pPh" class="input" value="${esc(step.config?.placeholder||"")}" placeholder="Enter text"></div></div>
        <div class="row"><div class="muted">Multiline</div><div><label style="display:inline-flex;gap:8px;align-items:center"><input id="pMl" type="checkbox" ${step.config?.multiline?"checked":""}> <span class="muted">Multiline</span></label></div></div>
      `;
    }

    if (step.type === "question_number"){
      tf.innerHTML = `
        <div class="row"><div class="muted">Min</div><div><input id="pMin" type="number" class="input" value="${step.config?.min ?? ""}"></div></div>
        <div class="row"><div class="muted">Max</div><div><input id="pMax" type="number" class="input" value="${step.config?.max ?? ""}"></div></div>
        <div class="row"><div class="muted">Step</div><div><input id="pStep" type="number" class="input" value="${step.config?.step ?? 1}"></div></div>
      `;
    }

    if (step.type === "question_choice_single" || step.type === "question_choice_multi"){
      tf.innerHTML = `
        <div class="row" style="align-items:start">
          <div class="muted">Options</div>
          <div>
            <div id="optList" class="stack" style="display:flex;flex-direction:column;gap:8px"></div>
            <button id="pAddOpt" class="sed-btn" type="button" style="margin-top:6px">+ Option</button>
          </div>
        </div>
      `;
      const list = tf.querySelector("#optList");
      const opts = step.config?.options || [];
      function draw(){
        list.innerHTML = "";
        opts.forEach((o,i)=>{
          const row = document.createElement("div"); row.className="row";
          row.innerHTML = `
            <input class="input" data-k="label" data-i="${i}" value="${esc(o.label||"")}" placeholder="Label">
            <input class="input" data-k="value" data-i="${i}" value="${esc(o.value||"")}" placeholder="Value">
            <button class="sed-btn" data-del data-i="${i}" type="button">Delete</button>`;
          list.appendChild(row);
        });
      }
      draw();
      list.addEventListener("input", e=>{
        const i = Number(e.target.getAttribute("data-i"));
        const k = e.target.getAttribute("data-k");
        if (k){ opts[i][k] = e.target.value; }
      });
      list.addEventListener("click", e=>{
        const del = e.target.closest("[data-del]");
        if (del){ const i = Number(del.getAttribute("data-i")); opts.splice(i,1); draw(); }
      });
      tf.querySelector("#pAddOpt").addEventListener("click", ()=>{ opts.push({label:"", value:""}); draw(); });
      step.config = step.config || {}; step.config.options = opts;
    }

    if (step.type === "capture_photo" || step.type === "capture_video" || step.type === "capture_audio"){
      tf.innerHTML = `
        <div class="row"><div class="muted">Allow multiple</div><div><label style="display:inline-flex;gap:8px;align-items:center"><input id="pMulti" type="checkbox" ${step.config?.multiple?"checked":""}> <span class="muted">Multiple files</span></label></div></div>
      `;
    }

    if (step.type === "sequence"){
      tf.innerHTML = `
        <div class="row" style="align-items:start">
          <div class="muted">Checklist</div>
          <div>
            <div id="seqList" style="display:flex;flex-direction:column;gap:8px"></div>
            <button id="pAddSeq" class="sed-btn" type="button" style="margin-top:6px">+ Item</button>
          </div>
        </div>
      `;
      const list = tf.querySelector("#seqList");
      const items = step.config?.steps || [];
      function draw(){
        list.innerHTML = "";
        items.forEach((o,i)=>{
          const row = document.createElement("div"); row.className="row";
          row.innerHTML = `
            <input class="input" data-i="${i}" value="${esc(o.text||"")}" placeholder="Describe step">
            <button class="sed-btn" data-del data-i="${i}" type="button">Delete</button>`;
          list.appendChild(row);
        });
      }
      draw();
      list.addEventListener("input", e=>{
        const i = Number(e.target.getAttribute("data-i"));
        items[i].text = e.target.value;
      });
      list.addEventListener("click", e=>{
        const del = e.target.closest("[data-del]");
        if (del){ const i = Number(del.getAttribute("data-i")); items.splice(i,1); draw(); }
      });
      tf.querySelector("#pAddSeq").addEventListener("click", ()=>{ items.push({text:""}); draw(); });
      step.config = step.config || {}; step.config.steps = items;
    }

    // wire changes for common fields
    body.querySelector("#pTitle").addEventListener("input", e=> step.title = e.target.value);
    body.querySelector("#pReq").addEventListener("change", e=> step.required = !!e.target.checked);
    if (step.type === "instruction"){
      body.querySelector("#pText").addEventListener("input", e=>{ step.config = step.config||{}; step.config.text = e.target.value; });
      body.querySelector("#pMedia").addEventListener("input", e=>{
        const lines = e.target.value.split(/\n+/).map(x=>x.trim()).filter(Boolean);
        step.config = step.config||{};
        step.config.referenceMedia = lines.map(u=>({ kind:/(\.mp4|\.webm|\.m3u8|\.mov)|youtube|vimeo/i.test(u)?"video":"image", uri:u }));
      });
    }
    if (step.type === "question_text"){
      body.querySelector("#pPh").addEventListener("input", e=>{ step.config = step.config||{}; step.config.placeholder = e.target.value; });
      body.querySelector("#pMl").addEventListener("change", e=>{ step.config = step.config||{}; step.config.multiline = !!e.target.checked; });
    }
    if (step.type === "question_number"){
      body.querySelector("#pMin").addEventListener("input", e=>{ step.config = step.config||{}; step.config.min  = e.target.value===""? null : Number(e.target.value); });
      body.querySelector("#pMax").addEventListener("input", e=>{ step.config = step.config||{}; step.config.max  = e.target.value===""? null : Number(e.target.value); });
      body.querySelector("#pStep").addEventListener("input", e=>{ step.config = step.config||{}; step.config.step = e.target.value===""? 1    : Number(e.target.value); });
    }
    if (step.type === "capture_photo" || step.type === "capture_video" || step.type === "capture_audio"){
      body.querySelector("#pMulti").addEventListener("change", e=>{ step.config = step.config||{}; step.config.multiple = !!e.target.checked; });
    }
  }

  function open({ step }, { title, onSave, onCancel } = {}){
    const { back, body, btnCancel, btnSave, close } = base(title || step.title || step.type);
    const working = JSON.parse(JSON.stringify(step)); // isolated edit buffer
    paintForm(working, body);

    btnCancel.addEventListener("click", ()=>{ try{ onCancel && onCancel(); }finally{ close(); } });
    btnSave.addEventListener("click", ()=>{
      // minimal validation per type can be added here
      if (typeof onSave === "function") onSave(working);
      close();
    });
  }

  window.StepEditorDrawer = { open };
})();
