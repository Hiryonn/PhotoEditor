/* PhotoEditor — Actions (séquences enregistrées) et traitement par lot */
'use strict';

const Actions = (() => {
  let list = [];            // [{ id, name, adapt, steps: [{ type, p, dw, dh, on }] }]
  let selected = null;      // id de l'action sélectionnée
  let expanded = new Set();
  let recording = null;     // id de l'action en cours d'enregistrement
  let playing = false;
  let cancelRequested = false;
  const nid = () => Math.random().toString(36).slice(2, 10);
  const clone = o => JSON.parse(JSON.stringify(o));
  const byId = id => list.find(a => a.id === id);

  /* ---------------- Persistance ---------------- */
  async function load() {
    try {
      let txt = null;
      if (api && api.dataGet) txt = await api.dataGet('actions');
      else txt = localStorage.getItem('pf-actions');
      if (txt) list = JSON.parse(txt).actions || [];
    } catch (e) { console.warn(e); }
    if (!list.length) list = defaultActions();
    selected = list[0] && list[0].id;
    render();
  }
  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      const txt = JSON.stringify({ app: 'PhotoEditor', kind: 'actions', actions: list });
      try {
        if (api && api.dataSet) await api.dataSet('actions', txt);
        else localStorage.setItem('pf-actions', txt);
      } catch (e) { console.warn(e); }
    }, 300);
  }
  function defaultActions() {
    return [
      { id: nid(), name: 'Exemple : photo web 1920px + netteté', adapt: true, steps: [
        { type: 'resize', p: { mode: 'fit', maxW: 1920, maxH: 1920, enlarge: false, smooth: 'high' }, on: true },
        { type: 'filter', p: { id: 'sharpen', label: 'Netteté', v: { a: 0.4 } }, on: true }
      ] },
      { id: nid(), name: 'Exemple : noir et blanc contrasté', adapt: true, steps: [
        { type: 'filter', p: { id: 'grayscale', label: 'Noir et blanc', v: {} }, on: true },
        { type: 'filter', p: { id: 'brightness', label: 'Luminosité / Contraste', v: { b: 0, c: 25 } }, on: true }
      ] }
    ];
  }

  /* ---------------- Description des étapes ---------------- */
  const ANCHORS = { '0,0': 'haut gauche', '.5,0': 'haut', '1,0': 'haut droite', '0,.5': 'gauche', '.5,.5': 'centre', '1,.5': 'droite', '0,1': 'bas gauche', '.5,1': 'bas', '1,1': 'bas droite' };
  const SHAPES = { rect: 'Rectangle', round: 'Rectangle arrondi', ellipse: 'Ellipse', line: 'Ligne', arrow: 'Flèche' };
  const R = Math.round;
  function describe(s) {
    const p = s.p || {};
    switch (s.type) {
      case 'filter': {
        const vals = Object.entries(p.v || {}).filter(([k, v]) => typeof v !== 'boolean').map(([k, v]) => typeof v === 'number' ? (Number.isInteger(v) ? v : v.toFixed(2)) : v);
        return p.label + (vals.length ? ` (${vals.join(', ')})` : '');
      }
      case 'resize':
        if (p.mode === 'pct') return `Taille de l'image : ${R(p.ratio * 100)} %`;
        if (p.mode === 'fit') return `Adapter la taille : ${p.maxW} × ${p.maxH}${p.enlarge ? ' (agrandir)' : ''}`;
        return `Taille de l'image : ${p.w} × ${p.h}`;
      case 'canvasSize': return `Zone de travail : ${p.w} × ${p.h} (${ANCHORS[p.anchor] || p.anchor})`;
      case 'rotate': return `Rotation ${p.deg}°`;
      case 'flip': return p.h ? 'Symétrie horizontale' : 'Symétrie verticale';
      case 'crop': return 'Recadrer selon la sélection';
      case 'trim': return 'Rogner la transparence';
      case 'layerNew': return 'Nouveau calque';
      case 'layerDuplicate': return 'Dupliquer le calque';
      case 'layerDelete': return 'Supprimer le calque';
      case 'layerMove': return p.dir > 0 ? 'Monter le calque' : 'Descendre le calque';
      case 'layerMerge': return 'Fusionner vers le bas';
      case 'flatten': return 'Aplatir l\'image';
      case 'mergeVisible': return 'Fusionner les calques visibles';
      case 'layerFlip': return p.h ? 'Symétrie horizontale du calque' : 'Symétrie verticale du calque';
      case 'layerViaCopy': return 'Calque par copier';
      case 'layerSelect': return p.fromTop === 0 ? 'Sélectionner le calque du haut' : `Sélectionner le calque n°${p.fromTop + 1} (depuis le haut)`;
      case 'layerVisible': return (p.visible ? 'Afficher' : 'Masquer') + ` le calque n°${p.fromTop + 1}`;
      case 'layerProps': return 'Calque : ' + [p.name && `nom « ${p.name} »`, p.opacity != null && `opacité ${p.opacity} %`, p.blend && (BLEND_MODES.find(b => b[0] === p.blend) || [, p.blend])[1]].filter(Boolean).join(', ');
      case 'selectAll': return 'Tout sélectionner';
      case 'deselect': return 'Désélectionner';
      case 'select': return `Sélection ${p.shape === 'ellipse' ? 'ellipse' : 'rectangle'} ${R(p.w)} × ${R(p.h)} à (${R(p.x)}, ${R(p.y)})`;
      case 'clear': return 'Effacer';
      case 'fillSel': return `Remplir ${p.color}`;
      case 'strokeSel': return `Contour ${p.w}px ${p.c}`;
      case 'fill': return `Pot de peinture ${p.color} à (${p.x}, ${p.y})`;
      case 'stroke': return `${p.erase ? 'Gomme' : 'Pinceau'} ${p.size}px${p.erase ? '' : ' ' + p.color} (${p.pts.length} points)`;
      case 'move': return `Déplacer de ${p.dx}, ${p.dy}`;
      case 'shape': return `Forme : ${SHAPES[p.o.kind] || p.o.kind}`;
      case 'gradient': return `Dégradé ${p.type === 'radial' ? 'radial' : 'linéaire'}`;
      case 'text': return `Texte « ${p.text.split('\n')[0].slice(0, 30)} »`;
      default: return s.type;
    }
  }

  /* ---------------- Enregistrement ---------------- */
  recHook = (type, params) => {
    if (!recording || playing) return;
    const a = byId(recording); if (!a) return;
    a.steps.push({ type, p: clone(params), dw: doc.w, dh: doc.h, on: true });
    expanded.add(a.id);
    save(); render();
    const box = $('#actions-list'); box.scrollTop = box.scrollHeight;
  };
  async function startRecording() {
    if (playing) return;
    let a = byId(selected);
    if (!a) { a = await newAction(); if (!a) return; }
    recording = a.id; expanded.add(a.id);
    render();
    toast(`● Enregistrement de « ${a.name} » — fais tes modifications, puis ■ pour arrêter`, 3500);
  }
  function stopRecording() {
    if (!recording) return;
    const a = byId(recording); recording = null; render(); save();
    if (a) toast(`Action « ${a.name} » enregistrée (${a.steps.length} étape${a.steps.length > 1 ? 's' : ''})`);
  }
  async function newAction() {
    const v = await showDialog({ title: 'Nouvelle action', okLabel: 'Créer et enregistrer', fields: [
      { id: 'name', label: 'Nom', type: 'text', value: 'Action ' + (list.length + 1) },
      { id: 'adapt', label: 'Adapter les positions à la taille de chaque image', type: 'checkbox', value: true }
    ] });
    if (!v) return null;
    const a = { id: nid(), name: v.name.trim() || 'Action', adapt: v.adapt, steps: [] };
    list.push(a); selected = a.id; save(); render();
    return a;
  }

  /* ---------------- Lecture ---------------- */
  function scaled(s) {
    const p = clone(s.p || {});
    if (!s.dw || !s.dh || (s.dw === doc.w && s.dh === doc.h) || !s.adapt) return p;
    const sx = doc.w / s.dw, sy = doc.h / s.dh, sm = (sx + sy) / 2;
    const pt = q => q && ({ ...q, x: q.x * sx, y: q.y * sy });
    switch (s.type) {
      case 'select': p.x *= sx; p.y *= sy; p.w *= sx; p.h *= sy; break;
      case 'fill': p.x *= sx; p.y *= sy; break;
      case 'stroke': p.pts = p.pts.map(([x, y, pr]) => [x * sx, y * sy, pr]); p.size *= sm; break;
      case 'move': p.dx = R(p.dx * sx); p.dy = R(p.dy * sy); break;
      case 'shape': p.a = pt(p.a); p.b = pt(p.b); p.o.width *= sm; break;
      case 'gradient': p.a = pt(p.a); p.b = pt(p.b); break;
      case 'text': p.x *= sx; p.y *= sy; p.size = Math.max(4, R(p.size * sm)); break;
      case 'strokeSel': p.w = Math.max(1, R(p.w * sm)); break;
    }
    return p;
  }
  const RUN = {
    filter: p => FILTERS[p.id] ? FILTERS[p.id](p.v || {}) : Promise.reject(new Error('Filtre inconnu : ' + p.id)),
    resize: p => doResize(p), canvasSize: p => doCanvasSize(p), rotate: p => rotateImage(p.deg), flip: p => flipImage(p.h),
    crop: () => cropToSelection(), trim: () => trimTransparent(),
    layerNew: () => layerNew(), layerDuplicate: () => layerDuplicate(), layerDelete: () => layerDelete(), layerMove: p => layerMove(p.dir),
    layerMerge: () => layerMerge(), flatten: () => flatten(), mergeVisible: () => mergeVisible(), layerFlip: p => layerFlip(p.h),
    layerViaCopy: () => layerViaCopy(), layerSelect: p => doLayerSelect(p), layerVisible: p => doLayerVisible(p), layerProps: p => doLayerProps(p),
    selectAll: () => selectAll(), deselect: () => deselect(), select: p => doSelect(p), clear: () => clearSelection(),
    fillSel: p => fillSelection(p.color), strokeSel: p => doStrokeSel(p),
    fill: p => doFill(p), stroke: p => doStroke(p), move: p => doMove(p.dx, p.dy), shape: p => doShape(p), gradient: p => doGradient(p), text: p => doText(p)
  };
  // Exécute les étapes d'une action sur le document actif
  async function runSteps(a, onStep) {
    for (let i = 0; i < a.steps.length; i++) {
      const s = a.steps[i];
      if (!s.on) continue;
      if (cancelRequested) throw new Error('Annulé');
      if (onStep) onStep(i, s);
      const fn = RUN[s.type];
      if (!fn) throw new Error('Étape inconnue : ' + s.type);
      try { await fn(scaled({ ...s, adapt: a.adapt !== false })); }
      catch (e) { throw new Error(`Étape ${i + 1} « ${describe(s)} » : ${e.message}`); }
      if (i % 3 === 2) await new Promise(r => setTimeout(r, 0));
    }
  }
  async function play() {
    const a = byId(selected);
    if (!a) { toast('Sélectionne une action.'); return; }
    if (!doc) { toast('Ouvre d\'abord une image.'); return; }
    if (recording) stopRecording();
    if (!a.steps.some(s => s.on)) { toast('Cette action est vide.'); return; }
    playing = true; cancelRequested = false; render();
    try { await runSteps(a, i => highlight(a.id, i)); toast(`▶ « ${a.name} » terminée`); }
    catch (e) { showChoice('Erreur pendant l\'action', escapeHtml(e.message), [{ id: 'ok', label: 'OK', primary: true }]); }
    finally { playing = false; highlight(null); render(); refreshAll(); }
  }
  function highlight(aid, i) {
    $$('#actions-list .astep').forEach(el => el.classList.toggle('running', el.dataset.a === aid && +el.dataset.i === i));
  }

  /* ---------------- Traitement par lot ---------------- */
  function progressBox(title) {
    const m = $('#modal');
    m.innerHTML = `<div class="mh">${title}</div><div class="mb"><p id="bp-text">Préparation…</p><div class="pbar"><div id="bp-bar"></div></div><p id="bp-sub" class="dim"></p></div><div class="mf"><button id="bp-cancel">Annuler</button></div>`;
    $('#modal-bg').classList.add('show'); modalOpen = true;
    $('#bp-cancel').onclick = () => { cancelRequested = true; $('#bp-cancel').disabled = true; $('#bp-cancel').textContent = 'Annulation…'; };
    return {
      set(i, n, text, sub) { $('#bp-text').textContent = text; $('#bp-bar').style.width = (n ? i / n * 100 : 0) + '%'; $('#bp-sub').textContent = sub || ''; },
      close() { $('#modal-bg').classList.remove('show'); modalOpen = false; }
    };
  }
  function encodeDoc(fmt, q) {
    compose();
    const out = makeCanvas(doc.w, doc.h), c = out.getContext('2d');
    if (fmt === 'jpg') { c.fillStyle = '#ffffff'; c.fillRect(0, 0, doc.w, doc.h); }
    c.drawImage(comp, 0, 0);
    const mime = fmt === 'jpg' ? 'image/jpeg' : 'image/' + fmt;
    return out.toDataURL(mime, q / 100).split(',')[1];
  }
  const fmtOf = ext => ext === 'jpeg' || ext === 'jpg' ? 'jpg' : ext === 'webp' ? 'webp' : 'png';
  const sepOf = p => p.includes('\\') ? '\\' : '/';
  const baseName = n => n.replace(/\.[^.\\/]+$/, '');
  async function writeImage(path, fmt, q) {
    const data = encodeDoc(fmt, q);
    if (api && api.web) { const r = await api.saveFile({ path, data, mkdir: true }); if (!r) throw new Error('Écriture impossible'); }
    else {
      const bin = atob(data), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      downloadBlob(new Blob([bytes], { type: fmt === 'jpg' ? 'image/jpeg' : 'image/' + fmt }), path.split(/[\\/]/).pop());
    }
  }

  async function batch() {
    if (playing) return;
    if (recording) stopRecording();
    if (!list.length) { toast('Crée d\'abord une action.'); return; }
    const canFolder = !!(api && api.pickFolder);
    const v = await showDialog({
      title: 'Traitement par lot', okLabel: 'Lancer',
      message: 'Rejoue une action sur plusieurs images automatiquement.',
      fields: [
        { id: 'action', label: 'Action', type: 'select', value: selected || list[0].id, options: list.map(a => [a.id, escapeHtml(a.name)]) },
        { id: 'source', label: 'Images à traiter', type: 'select', value: canFolder ? 'folder' : 'open', options: [['open', `Images ouvertes (${docs.length})`], ...(canFolder ? [['folder', 'Un dossier (choisi ensuite)']] : [])] },
        ...(canFolder ? [{ id: 'recursive', label: 'Inclure les sous-dossiers', type: 'checkbox', value: false }] : []),
        { id: 'dest', label: 'Résultat', type: 'select', value: canFolder ? 'folder' : 'none', options: [
          ['folder', canFolder ? 'Enregistrer dans un dossier (choisi ensuite)' : 'Télécharger les images'],
          ['overwrite', 'Remplacer les fichiers d\'origine'],
          ['none', 'Ne pas enregistrer (images ouvertes seulement)']] },
        { id: 'fmt', label: 'Format', type: 'select', value: 'same', options: [['same', 'Identique à l\'original'], ['png', 'PNG'], ['jpg', 'JPEG'], ['webp', 'WebP']] },
        { id: 'q', label: 'Qualité JPEG/WebP', type: 'range', min: 1, max: 100, value: 92 },
        { id: 'suffix', label: 'Ajouter au nom', type: 'text', value: '' }
      ]
    });
    if (!v) return;
    const a = byId(v.action);
    if (!a || !a.steps.some(s => s.on)) { toast('Cette action est vide.'); return; }
    if (v.source === 'folder' && v.dest === 'none') { toast('Pour un dossier, choisis où enregistrer les résultats.'); return; }
    if (v.source === 'open' && !docs.length) { toast('Aucune image ouverte.'); return; }
    if (v.dest === 'overwrite') {
      const ok = await showChoice('Remplacer les originaux ?', 'Les fichiers d\'origine seront écrasés. Cette opération ne peut pas être annulée.', [{ id: 'yes', label: 'Remplacer' }, { id: 'no', label: 'Annuler', primary: true }]);
      if (ok !== 'yes') return;
    }
    let srcDir = null, destDir = null, files = [];
    if (v.source === 'folder') {
      srcDir = await api.pickFolder('Choisis le dossier d\'images à traiter'); if (!srcDir) return;
      files = await api.listImages(srcDir, !!v.recursive);
      if (!files.length) { toast('Aucune image trouvée dans ce dossier.'); return; }
    }
    if (v.dest === 'folder' && canFolder) {
      destDir = await api.pickFolder('Choisis le dossier où enregistrer les résultats'); if (!destDir) return;
    }

    playing = true; cancelRequested = false; render();
    const pb = progressBox(`Traitement par lot — ${a.name}`);
    const errors = []; let done = 0;
    const targetPath = (origPath, name, ext) => {
      const fmt = v.fmt === 'same' ? fmtOf(ext) : v.fmt;
      const file = baseName(name) + v.suffix + '.' + fmt;
      if (v.dest === 'overwrite') return { path: origPath ? origPath.replace(/[^\\/]+$/, '') + baseName(name) + v.suffix + '.' + fmt : null, fmt };
      if (!destDir) return { path: file, fmt };
      let rel = '';
      if (srcDir && origPath && origPath.startsWith(srcDir)) rel = origPath.slice(srcDir.length).replace(/^[\\/]+/, '').replace(/[^\\/]+$/, '');
      const sep = sepOf(destDir);
      return { path: destDir.replace(/[\\/]+$/, '') + sep + rel + file, fmt };
    };
    const prevDoc = doc;
    try {
      if (v.source === 'open') {
        const targets = docs.slice();
        for (let k = 0; k < targets.length; k++) {
          if (cancelRequested) break;
          const d = targets[k];
          pb.set(k, targets.length, `${k + 1} / ${targets.length} : ${d.name}`);
          activateDoc(docs.indexOf(d));
          try {
            await runSteps(a, i => pb.set(k + i / a.steps.length, targets.length, `${k + 1} / ${targets.length} : ${d.name}`, describe(a.steps[i])));
            if (v.dest !== 'none') {
              const ext = (d.exportPath || '').split('.').pop().toLowerCase();
              const t = targetPath(d.exportPath, d.exportPath ? d.exportPath.split(/[\\/]/).pop() : d.name + '.png', ext);
              if (!t.path) throw new Error('fichier d\'origine inconnu (image non ouverte depuis un fichier)');
              await writeImage(t.path, t.fmt, v.q);
            }
            done++;
          } catch (e) { errors.push(`${d.name} : ${e.message}`); }
        }
        const pi = docs.indexOf(prevDoc); if (pi >= 0) activateDoc(pi);
      } else {
        for (let k = 0; k < files.length; k++) {
          if (cancelRequested) break;
          const path = files[k], name = path.split(/[\\/]/).pop();
          pb.set(k, files.length, `${k + 1} / ${files.length} : ${name}`);
          try {
            const f = await api.readFile(path);
            const img = await loadImage(`data:${MIME[f.ext] || 'image/png'};base64,${f.base64}`);
            const w = img.naturalWidth || 512, h = img.naturalHeight || 512;
            const d = makeDoc(w, h, baseName(name)); d.temp = true;
            const l = createLayer('Arrière-plan', w, h); l.ctx.drawImage(img, 0, 0, w, h); d.layers.push(l);
            doc = d; resizeComp(); fitView();
            await runSteps(a, i => pb.set(k + i / a.steps.length, files.length, `${k + 1} / ${files.length} : ${name}`, describe(a.steps[i])));
            const t = targetPath(path, name, f.ext);
            await writeImage(t.path, t.fmt, v.q);
            done++;
          } catch (e) { errors.push(`${name} : ${e.message}`); }
          await new Promise(r => setTimeout(r, 0));
        }
        doc = null;
        const i = docs.indexOf(prevDoc);
        activateDoc(i >= 0 ? i : docs.length - 1);
      }
    } finally {
      playing = false; pb.close(); render(); refreshAll();
    }
    const total = v.source === 'open' ? docs.length : files.length;
    let msg = `<b>${done}</b> image${done > 1 ? 's' : ''} traitée${done > 1 ? 's' : ''} sur ${total}.`;
    if (cancelRequested) msg += '<br>Traitement annulé.';
    if (destDir) msg += `<br>Dossier : ${escapeHtml(destDir)}`;
    if (errors.length) msg += `<br><br>Problèmes :<br>${errors.slice(0, 12).map(escapeHtml).join('<br>')}${errors.length > 12 ? '<br>…' : ''}`;
    cancelRequested = false;
    showChoice('Traitement par lot terminé', msg, [{ id: 'ok', label: 'OK', primary: true }]);
  }

  /* ---------------- Import / export ---------------- */
  async function exportAction() {
    const a = byId(selected); if (!a) { toast('Sélectionne une action.'); return; }
    const txt = JSON.stringify({ app: 'PhotoEditor', kind: 'actions', actions: [a] }, null, 1);
    const name = a.name.replace(/[\\/:*?"<>|]/g, '_') + '.pfaction';
    if (api) { const p = await api.saveFile({ title: 'Exporter l\'action', defaultPath: name, filters: [{ name: 'Action PhotoEditor', extensions: ['pfaction'] }], data: txt, encoding: 'utf8' }); if (p) toast('Action exportée'); }
    else downloadBlob(new Blob([txt], { type: 'application/json' }), name);
  }
  async function importAction() {
    const files = api ? await api.openFile({ title: 'Importer des actions', filters: [{ name: 'Action PhotoEditor', extensions: ['pfaction'] }] }) : await pickFilesBrowser();
    for (const f of files) {
      try { importData(JSON.parse(b64ToText(f.base64))); } catch (e) { toast('Fichier d\'action invalide : ' + f.name); }
    }
  }
  function importData(data) {
    if (!data || !Array.isArray(data.actions)) throw new Error('invalide');
    data.actions.forEach(a => { a.id = nid(); if (list.some(b => b.name === a.name)) a.name += ' (importée)'; list.push(a); selected = a.id; });
    save(); render(); toast(`${data.actions.length} action(s) importée(s)`);
  }
  window.importActionData = d => { try { importData(d); } catch (e) { toast('Fichier d\'action invalide'); } };

  async function renameAction() {
    const a = byId(selected); if (!a) return;
    const v = await showDialog({ title: 'Options de l\'action', fields: [
      { id: 'name', label: 'Nom', type: 'text', value: a.name },
      { id: 'adapt', label: 'Adapter les positions à la taille de chaque image', type: 'checkbox', value: a.adapt !== false }
    ] });
    if (v) { a.name = v.name.trim() || a.name; a.adapt = v.adapt; save(); render(); }
  }
  async function deleteSelected() {
    const a = byId(selected); if (!a) return;
    const r = await showChoice('Supprimer l\'action', `Supprimer « ${escapeHtml(a.name)} » ?`, [{ id: 'yes', label: 'Supprimer' }, { id: 'no', label: 'Annuler', primary: true }]);
    if (r !== 'yes') return;
    if (recording === a.id) recording = null;
    list = list.filter(x => x !== a); selected = list[0] && list[0].id; save(); render();
  }
  function duplicateAction() {
    const a = byId(selected); if (!a) return;
    const b = clone(a); b.id = nid(); b.name += ' copie'; list.splice(list.indexOf(a) + 1, 0, b); selected = b.id; save(); render();
  }

  /* ---------------- Interface ---------------- */
  function render() {
    const box = $('#actions-list'); if (!box) return;
    box.innerHTML = '';
    list.forEach(a => {
      const row = document.createElement('div');
      row.className = 'arow' + (a.id === selected ? ' sel' : '') + (a.id === recording ? ' rec' : '');
      const open = expanded.has(a.id);
      row.innerHTML = `<span class="caret">${open ? '▾' : '▸'}</span><span class="aname">${escapeHtml(a.name)}</span><span class="acount">${a.steps.length}</span>`;
      row.querySelector('.caret').onclick = e => { e.stopPropagation(); open ? expanded.delete(a.id) : expanded.add(a.id); render(); };
      row.onclick = () => { selected = a.id; render(); };
      row.ondblclick = () => { selected = a.id; renameAction(); };
      box.appendChild(row);
      if (open) {
        if (!a.steps.length) box.insertAdjacentHTML('beforeend', `<div class="astep empty">${a.id === recording ? 'En attente de tes modifications…' : 'Aucune étape'}</div>`);
        a.steps.forEach((s, i) => {
          const st = document.createElement('div');
          st.className = 'astep' + (s.on ? '' : ' off'); st.dataset.a = a.id; st.dataset.i = i;
          st.innerHTML = `<input type="checkbox" ${s.on ? 'checked' : ''} title="Activer / désactiver cette étape"><span class="sdesc" title="${escapeHtml(describe(s))}">${escapeHtml(describe(s))}</span><button class="sbtn up" title="Monter">↑</button><button class="sbtn del" title="Supprimer l'étape">✕</button>`;
          st.querySelector('input').onchange = e => { s.on = e.target.checked; save(); render(); };
          st.querySelector('.del').onclick = () => { a.steps.splice(i, 1); save(); render(); };
          st.querySelector('.up').onclick = () => { if (i > 0) { [a.steps[i - 1], a.steps[i]] = [a.steps[i], a.steps[i - 1]]; save(); render(); } };
          st.onclick = e => { if (e.target.tagName !== 'INPUT' && e.target.tagName !== 'BUTTON') { selected = a.id; render(); } };
          box.appendChild(st);
        });
      }
    });
    $('#act-rec').classList.toggle('on', !!recording);
    $('#act-play').disabled = playing || !!recording;
    $('#act-batch').disabled = playing;
    const st = $('#st-rec');
    if (st) st.textContent = recording ? `● Enregistrement : ${byId(recording)?.name || ''}` : playing ? '▶ Lecture en cours…' : '';
  }

  function build() {
    $('#act-rec').onclick = () => recording ? stopRecording() : startRecording();
    $('#act-stop').onclick = stopRecording;
    $('#act-play').onclick = play;
    $('#act-new').onclick = async () => { const a = await newAction(); if (a) startRecording(); };
    $('#act-batch').onclick = batch;
    $('#act-more').onclick = e => {
      e.stopPropagation();
      const m = $('#act-menu'); m.classList.toggle('show');
    };
    document.addEventListener('mousedown', e => { if (!e.target.closest('#act-menu') && e.target.id !== 'act-more') $('#act-menu').classList.remove('show'); });
    $$('#act-menu [data-a]').forEach(b => b.onclick = () => {
      $('#act-menu').classList.remove('show');
      ({ rename: renameAction, dup: duplicateAction, del: deleteSelected, export: exportAction, import: importAction, batch })[b.dataset.a]();
    });
    load();
  }

  // Menu « Actions » dans la barre de menus
  MENUS.splice(MENUS.length - 1, 0, { label: 'Actions', items: [
    ['Nouvelle action…', '', async () => { const a = await newAction(); if (a) startRecording(); }],
    ['Démarrer / arrêter l\'enregistrement', 'F9', () => recording ? stopRecording() : startRecording()],
    ['Lire l\'action sélectionnée', 'F10', play],
    '-',
    ['Traitement par lot…', 'Ctrl+Alt+B', batch],
    '-',
    ['Options de l\'action…', '', renameAction],
    ['Dupliquer l\'action', '', duplicateAction],
    ['Supprimer l\'action', '', deleteSelected],
    '-',
    ['Importer des actions…', '', importAction],
    ['Exporter l\'action…', '', exportAction]
  ] });
  document.addEventListener('keydown', e => {
    if (modalOpen || e.target.matches('input, textarea, select')) return;
    if (e.key === 'F9') { e.preventDefault(); recording ? stopRecording() : startRecording(); }
    else if (e.key === 'F10') { e.preventDefault(); play(); }
    else if (e.ctrlKey && e.altKey && e.key.toLowerCase() === 'b') { e.preventDefault(); batch(); }
  });
  window.addEventListener('DOMContentLoaded', build);

  return { play, batch, startRecording, stopRecording, get list() { return list; }, get recording() { return recording; }, importData, describe };
})();
