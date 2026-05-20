/* ============================================================================
 * ReliaPro — inspection-result-drawer.js
 * Rich result viewer + (optional) file management for in-progress runs
 *
 * • Inline media for response.files (prefers file.uri/url/fileUrl)
 * • Fallback: match global attachments by filename (as before)
 * • Applies toRelia() for '/uploads/*'
 * • NEW (optional): If opened with { editable:true } AND execution not submitted,
 *   shows "Remove" next to each file → persists via save_step (soft-delete)
 * ========================================================================== */
(function(){
  if (window.InspectionResultDrawer) return;

  const API = (typeof window.API !== 'undefined' ? window.API : '/api');

  // ---------------------------- Styles --------------------------------
  const s = document.createElement('style'); s.textContent = `
    .ird-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.5);display:flex;justify-content:flex-end;opacity:0;pointer-events:none}
    .ird-backdrop.ird-show{opacity:1;pointer-events:auto}
    .ird{width:min(760px,100%);height:100%;background:#0b1222;color:#e6f0ff;display:flex;flex-direction:column;
      box-shadow:-8px 0 24px rgba(0,0,0,.4);transform:translateX(4%);transition:transform .12s ease}
    .ird-show .ird{transform:translateX(0)}
    .ird-h{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid #21304a;
      position:sticky;top:0;background:#0b1222;z-index:1}
    .ird-title{font-weight:700;font-size:16px}
    .ird-btn{border:1px solid #21304a;background:#0f1b30;color:#e6f0ff;padding:6px 10px;border-radius:10px;cursor:pointer}
    .ird-body{padding:14px;overflow:auto;display:flex;flex-direction:column;gap:12px}
    .ird-card{border:1px solid #21304a;border-radius:12px;padding:10px;background:#0f172a}
    .ird-kv{display:grid;grid-template-columns:140px 1fr;gap:6px;align-items:start}
    .ird-meta{font-size:12px;color:#9bb3d3}
    .ird-resp{display:flex;flex-direction:column;gap:10px}
    .ird-resp-item{border:1px solid #21304a;border-radius:12px;padding:10px;background:#0f1b30}
    .ird-field{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:6px}
    .ird-field .fn{font-weight:700}
    .ird-field .q{color:#cfe1ff}
    .ird-val{white-space:pre-wrap}
    .ird-files{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px;margin-top:6px}
    .ird-files img,.ird-files video,.ird-files audio{width:100%;height:auto;border-radius:8px;background:#000}
    .ird-media-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px}
    .ird-media-grid img,.ird-media-grid video,.ird-media-grid audio{width:100%;height:auto;border-radius:8px;background:#000}
    .pill{display:inline-block;padding:2px 8px;border-radius:999px;border:1px solid #21304a;background:#0f1b30;font-size:12px}
    .ird-minirow{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px}
    .ird-minirow .name{font-size:12px;color:#9bb3d3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  `; document.head.appendChild(s);

  // ----------------------------- Utils --------------------------------------
  const esc = (s)=> String(s ?? '').replace(/[&<>"]/g,c=>({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const baseName = (p)=> String(p||'').split('/').pop().toLowerCase();
  const toRelia = (u)=>{ if(!u) return ''; u=String(u); if (u.startsWith('/uploads/')) return '/reliapro'+u; return u; };

  async function getJSON(url){
    const r = await fetch(url, { cache:'no-store' });
    if (!r.ok) throw new Error(await r.text());
    return r.json();
  }
  async function postJSON(url, body){
    const r = await fetch(url, {
      method:'POST', headers:{ 'Content-Type':'application/json','Accept':'application/json' },
      body: JSON.stringify(body||{}), cache:'no-store'
    });
    if (!r.ok) throw new Error(await r.text());
    return r.json();
  }
  async function fetchExecution(id){
    return getJSON(`${API}/inspections.php?action=get_execution&id=${encodeURIComponent(id)}&_ts=${Date.now()}`);
  }
  async function fetchWorkflowMaybe(key, version){
    if (!key) return null;
    try {
      return await getJSON(`${API}/inspections.php?action=get_workflow&key=${encodeURIComponent(key)}${version!=null?`&version=${encodeURIComponent(version)}`:''}`);
    } catch { return null; }
  }

  // Build quick lookup for attachments by filename and uri basename
  function makeAttachmentIndex(attachments){
    const byName = new Map();
    (attachments||[]).forEach(a=>{
      const nm = baseName(a.name||a.path||a.uri||''); if (nm) byName.set(nm, a);
      const bn = baseName(a.uri||a.path||'');         if (bn) byName.set(bn, a);
    });
    return {
      find: (file)=> {
        if (!file) return undefined;
        const name = baseName(file.name || file.uri || file.url || file.fileUrl || '');
        return (name && byName.get(name)) || undefined;
      }
    };
  }

  // Inline media for response.files — prefer file.uri/url/fileUrl, else map via attachments
  function renderResponseFiles(container, files, attIndex, editable, onRemove){
    if (!Array.isArray(files) || !files.length) return;
    const grid = document.createElement('div'); grid.className='ird-files';
    files.forEach((f, i)=>{
      const srcRaw =
        f.uri || f.url || f.fileUrl ||
        (attIndex.find(f)?.uri) || (attIndex.find(f)?.path) || '';
      const src = toRelia(srcRaw) || srcRaw;
      const name = (f.name || '').toLowerCase();
      const type = (f.type || '').toLowerCase();

      const cell = document.createElement('div');
      if (!src) { cell.textContent = f.name || '(file)'; grid.appendChild(cell); return; }

      let mediaEl;
      if (/\.(jpg|jpeg|png|gif|webp|bmp)$/i.test(name) || type.startsWith('image/')) {
        mediaEl = document.createElement('img'); mediaEl.src=src; mediaEl.alt='';
      } else if (/\.(mp4|webm|ogg|mov|m4v)$/i.test(name) || type.startsWith('video/')) {
        mediaEl = document.createElement('video'); mediaEl.src=src; mediaEl.controls=true; mediaEl.playsInline=true;
      } else if (/\.(mp3|wav|ogg|m4a|aac)$/i.test(name) || type.startsWith('audio/')) {
        mediaEl = document.createElement('audio'); mediaEl.src=src; mediaEl.controls=true;
      } else {
        mediaEl = document.createElement('a'); mediaEl.href=src; mediaEl.target='_blank'; mediaEl.rel='noopener'; mediaEl.textContent=(f.name||'file');
      }
      cell.appendChild(mediaEl);

      // Optional remove action (in-progress + editable)
      if (editable){
        const row = document.createElement('div'); row.className='ird-minirow';
        const nm = document.createElement('div'); nm.className='name'; nm.textContent = f.name || '';
        const btn = document.createElement('button'); btn.className='ird-btn'; btn.textContent='Remove';
        btn.onclick = ()=> onRemove(i);
        row.appendChild(nm); row.appendChild(btn);
        cell.appendChild(row);
      }

      grid.appendChild(cell);
    });
    if (grid.children.length) container.appendChild(grid);
  }

  function getStepDef(workflow, idx){
    if (!workflow || typeof idx !== 'number') return null;
    if (Array.isArray(workflow.steps) && workflow.steps[idx]) return workflow.steps[idx];
    if (Array.isArray(workflow.versions) && workflow.versions[0]?.steps?.[idx]) return workflow.versions[0].steps[idx];
    return null;
  }
  function stepFieldKey(step){ return step?.key || step?.name || step?.id || null; }
  function stepQuestion(step){ return step?.prompt || step?.label || step?.title || null; }

  // For sequences, get label/identifier for an item index
  function seqItemLabelFromStep(step, idx){
    if (!step || typeof idx !== 'number') return null;
    const pools = [];
    if (Array.isArray(step.items)) pools.push(step.items);
    if (Array.isArray(step.sequence)) pools.push(step.sequence);
    if (step.options && Array.isArray(step.options.items)) pools.push(step.options.items);
    for (const arr of pools){
      const it = arr[idx];
      if (it) return it.label || it.title || it.name || it.id || it.key || null;
    }
    return null;
  }

  // Persist files for a single response idx (soft-delete: rewrite captured.files)
  async function persistFilesOnly(execId, idx, files, version){
    await postJSON(`${API}/inspections.php?action=save_step`, {
      id: execId, idx: idx,
      captured: { files: files },
      value: { files: files }, // keep back-compat
      version: Number(version||1),
      fieldKey: null, fieldLabel: null, prompt: null
    });
  }

  // ------------------------------- API ---------------------------------
  const Drawer = {
    async open(executionId, options){
      const opts = options || {};
      const wrap = document.createElement('div'); wrap.className='ird-backdrop';
      const panel = document.createElement('div'); panel.className='ird';
      wrap.appendChild(panel);

      const head = document.createElement('div'); head.className='ird-h';
      const title = document.createElement('div'); title.className='ird-title'; title.textContent='Inspection Result';
      const close = document.createElement('button'); close.className='ird-btn'; close.textContent='Close';
      head.appendChild(title); head.appendChild(close);

      const body = document.createElement('div'); body.className='ird-body';

      panel.appendChild(head); panel.appendChild(body);
      document.body.appendChild(wrap);
      requestAnimationFrame(()=> wrap.classList.add('ird-show'));

      close.onclick = ()=>{ wrap.classList.remove('ird-show'); setTimeout(()=>wrap.remove(), 140); };

      try{
        const ex = await fetchExecution(executionId);
        const wf = await fetchWorkflowMaybe(ex.workflowKey, ex.workflowVersion||ex.version);
        const attIndex = makeAttachmentIndex(ex.attachments || ex.docs || []);

        const editable = !!opts.editable && String(ex.status||"").toLowerCase() !== "submitted";

        // Meta card
        const meta = document.createElement('div'); meta.className='ird-card';
        const metaGrid = document.createElement('div'); metaGrid.className='ird-kv';
        function row(k, v){ const a=document.createElement('div');a.className='ird-meta';a.textContent=k; const b=document.createElement('div');b.textContent=v; metaGrid.append(a,b); }
        row('Execution ID', ex.id||'');
        row('Workflow', (wf?.name||ex.workflowKey||'') + (ex.workflowVersion?' • v'+ex.workflowVersion:''));
        row('Status', ex.status||'');
        if (ex.startedAt) row('Started', ex.startedAt);
        if (ex.submittedAt) row('Submitted', ex.submittedAt);
        meta.appendChild(metaGrid);
        body.appendChild(meta);

        // Responses
        const respBox = document.createElement('div'); respBox.className='ird-resp';
        (ex.responses||[]).forEach((r)=>{
          const item = document.createElement('div'); item.className='ird-resp-item';
          const step = getStepDef(wf, r.idx);
          const fieldKey = r.fieldKey || stepFieldKey(step) || '';
          const label = r.fieldLabel || fieldKey || '';
          const qText = r.prompt || stepQuestion(step) || '';

          const fieldHead = document.createElement('div'); fieldHead.className='ird-field';
          const fn = document.createElement('div'); fn.className='fn'; fn.textContent = label || '(Field)';
          const q  = document.createElement('div'); q.className='q';  q.textContent = qText || '';
          fieldHead.appendChild(fn); if (qText) fieldHead.appendChild(q);
          item.appendChild(fieldHead);

          // value text/number/single/multi (if present)
          const c = r.captured || r.value || {};
          const textish = c.text!=null ? String(c.text) :
                          (typeof c.number === 'number' ? String(c.number) :
                          (Array.isArray(c.multi) ? c.multi.join(', ') :
                          (c.single!=null ? String(c.single) : '')));
          if (textish) {
            const val = document.createElement('div'); val.className='ird-val'; val.textContent = textish;
            item.appendChild(val);
          }

          // files (with optional remove controls)
          const files = Array.isArray(c.files) ? c.files.slice() : [];
          const filesWrap = document.createElement('div');
          renderResponseFiles(filesWrap, files, attIndex, editable, async (i)=>{
            files.splice(i,1);
            await persistFilesOnly(ex.id, r.idx, files, ex.workflowVersion||ex.version||1);
            filesWrap.innerHTML = ""; // re-render after save
            renderResponseFiles(filesWrap, files, attIndex, editable, arguments.callee);
          });
          item.appendChild(filesWrap);

          respBox.appendChild(item);
        });
        body.appendChild(respBox);

        // Global attachments (unchanged)
        if (Array.isArray(ex.attachments) && ex.attachments.length){
          const attachmentsCard = document.createElement('div'); attachmentsCard.className='ird-card';
          const title = document.createElement('div'); title.className='ird-meta'; title.textContent = 'Attachments';
          const grid  = document.createElement('div'); grid.className='ird-media-grid';
          attachmentsCard.append(title, grid);
          (ex.attachments||[]).forEach(a=>{
            const srcRaw = a.uri || a.path || '';
            const src = toRelia(srcRaw) || srcRaw;
            const name = (a.name || a.path || '').toLowerCase();
            const kind = (a.kind || '').toLowerCase();
            if (!src) return;
            if (kind==='photo' || /\.(jpg|jpeg|png|gif|webp|bmp)$/i.test(name)) {
              const img=document.createElement('img'); img.src=src; img.alt=''; grid.appendChild(img);
            } else if (/\.(mp4|webm|ogg|mov|m4v)$/i.test(name)) {
              const v=document.createElement('video'); v.src=src; v.controls=true; v.playsInline=true; grid.appendChild(v);
            } else if (/\.(mp3|wav|ogg|m4a|aac)$/i.test(name)) {
              const aEl=document.createElement('audio'); aEl.src=src; aEl.controls=true; grid.appendChild(aEl);
            } else {
              const link=document.createElement('a'); link.href=src; link.target='_blank'; link.rel='noopener'; link.textContent=(a.name||a.path||'file');
              const p=document.createElement('div'); p.appendChild(link); grid.appendChild(p);
            }
          });
          body.appendChild(attachmentsCard);
        }

      }catch(e){
        console.error("[InspectionResultDrawer] failed", e);
        body.innerHTML = '<div class="ird-card">Failed to load inspection.</div>';
      }

      return {
        close: ()=> close.click()
      };
    }
  };

  window.InspectionResultDrawer = Drawer;
})();
