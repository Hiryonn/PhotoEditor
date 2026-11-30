/* PhotoDraw — éditeur d'images
 * Fonctionne dans Electron (window.api) et aussi dans un navigateur (repli). */
'use strict';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const api = window.api || null;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ======================================================================
 * Utilitaires canvas / couleurs
 * ==================================================================== */
function makeCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function cloneCanvas(src) { const c = makeCanvas(src.width, src.height); c.getContext('2d').drawImage(src, 0, 0); return c; }
function hexToRgb(hex) {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function rgbToHex(r, g, b) { return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join(''); }
function rgba(hex, a) { const c = hexToRgb(hex); return `rgba(${c.r},${c.g},${c.b},${a})`; }
function loadImage(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}
function b64ToText(b64) {
  const bin = atob(b64); const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
function textToB64(text) {
  const bytes = new TextEncoder().encode(text); let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon' };

function toast(msg, ms = 1800) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

/* ======================================================================
 * État global
 * ==================================================================== */
const docs = [];
let doc = null;          // document actif
let comp = null, compCtx = null, compDirty = true;
let zoom = 1, panX = 0, panY = 0;
let fg = '#000000', bg = '#ffffff';
let currentTool = 'brush';
let spaceDown = false;
let hover = null;        // position souris en coordonnées document
let antsOffset = 0;
let clipboard = null;    // { canvas, x, y, fresh }
let uid = 1;

const opts = {
  brush: { size: 20, opacity: 100, hardness: 100 },
  eraser: { size: 30, opacity: 100, hardness: 100 },
  fill: { tolerance: 32, contiguous: true, allLayers: false },
  select: { shape: 'rect' },
  shape: { kind: 'rect', fill: true, stroke: false, width: 4, newLayer: true },
  gradient: { type: 'linear', mode: 'fgbg' },
  text: { font: 'Arial', size: 48, bold: false, italic: false }
};

const BLEND_MODES = [
  ['source-over', 'Normal'], ['multiply', 'Produit'], ['screen', 'Superposition (écran)'], ['overlay', 'Incrustation'],
  ['darken', 'Obscurcir'], ['lighten', 'Éclaircir'], ['color-dodge', 'Densité couleur −'], ['color-burn', 'Densité couleur +'],
  ['hard-light', 'Lumière crue'], ['soft-light', 'Lumière tamisée'], ['difference', 'Différence'], ['exclusion', 'Exclusion'],
  ['hue', 'Teinte'], ['saturation', 'Saturation'], ['color', 'Couleur'], ['luminosity', 'Luminosité']
];

/* ======================================================================
 * Documents et calques
 * ==================================================================== */
function createLayer(name, w, h) {
  const canvas = makeCanvas(w, h);
  return { id: uid++, name, canvas, ctx: canvas.getContext('2d'), visible: true, opacity: 1, blend: 'source-over' };
}
const L = () => doc.layers[doc.active];

function addDocument(d) {
  if (doc) saveView();
  d.view = null;
  docs.push(d);
  activateDoc(docs.length - 1);
}
function makeDoc(w, h, name) {
  return { w, h, name: name || 'Sans titre', path: null, layers: [], active: 0, dirty: false, sel: null, undo: [], redo: [], view: null };
}
function newDocument(w, h, fill, name) {
  const d = makeDoc(w, h, name);
  const l = createLayer(fill ? 'Arrière-plan' : 'Calque 1', w, h);
  if (fill) { l.ctx.fillStyle = fill; l.ctx.fillRect(0, 0, w, h); }
  d.layers.push(l);
  addDocument(d);
}
function saveView() { if (doc) doc.view = { zoom, panX, panY }; }
function activateDoc(i) {
  if (doc && docs.includes(doc)) saveView();
  doc = docs[i] || null;
  if (doc) {
    comp = makeCanvas(doc.w, doc.h); compCtx = comp.getContext('2d', { willReadFrequently: true });
    if (doc.view) ({ zoom, panX, panY } = doc.view); else fitView();
  }
  $('#welcome').style.display = doc ? 'none' : 'flex';
  refreshAll();
}
async function closeDoc(i) {
  const d = docs[i];
  if (d.dirty) {
    const r = await showChoice('Fermer le document', `« ${d.name} » contient des modifications non enregistrées.`,
      [{ id: 'save', label: 'Enregistrer', primary: true }, { id: 'discard', label: 'Ne pas enregistrer' }, { id: 'cancel', label: 'Annuler' }]);
    if (r === 'cancel' || !r) return false;
    if (r === 'save') { activateDoc(i); if (!(await saveProject())) return false; }
  }
  docs.splice(i, 1);
  if (doc === d) { doc = null; activateDoc(Math.min(i, docs.length - 1)); }
  else refreshAll();
  return true;
}
function markDirty() { if (doc && !doc.dirty) { doc.dirty = true; renderTabs(); updateTitle(); } }
function resizeComp() { comp = makeCanvas(doc.w, doc.h); compCtx = comp.getContext('2d', { willReadFrequently: true }); compDirty = true; }

/* ======================================================================
 * Historique
 * ==================================================================== */
const MAX_HISTORY = 30;
const HISTORY_BUDGET = 500e6; // octets max gardés en mémoire pour l'historique (grosses photos)
const snapBytes = s => s.w * s.h * 4 * s.layers.length;
function snapshot(label) {
  return {
    label, w: doc.w, h: doc.h, active: doc.active, sel: doc.sel ? { ...doc.sel } : null,
    layers: doc.layers.map(l => ({ id: l.id, name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, canvas: cloneCanvas(l.canvas) }))
  };
}
let recHook = null;
function rec(type, params = {}) { if (recHook && doc && !doc.temp) recHook(type, params); }
function pushHistory(label) {
  if (doc.temp) return;
  doc.undo.push(snapshot(label));
  const total = () => doc.undo.reduce((a, s) => a + snapBytes(s), 0);
  while (doc.undo.length > MAX_HISTORY || (doc.undo.length > 2 && total() > HISTORY_BUDGET)) doc.undo.shift();
  doc.redo = [];
  markDirty();
  renderHistory();
}
function restoreSnapshot(s) {
  const sizeChanged = s.w !== doc.w || s.h !== doc.h;
  doc.w = s.w; doc.h = s.h;
  doc.layers = s.layers.map(o => {
    const l = createLayer(o.name, s.w, s.h);
    Object.assign(l, { id: o.id, visible: o.visible, opacity: o.opacity, blend: o.blend });
    l.ctx.drawImage(o.canvas, 0, 0);
    return l;
  });
  doc.active = clamp(s.active, 0, doc.layers.length - 1);
  doc.sel = s.sel;
  if (sizeChanged) { resizeComp(); fitView(); }
}
function undo() {
  if (!doc || !doc.undo.length) return;
  const s = doc.undo.pop();
  doc.redo.push(snapshot(s.label));
  restoreSnapshot(s); markDirty(); refreshAll();
  toast('Annuler : ' + s.label);
}
function redo() {
  if (!doc || !doc.redo.length) return;
  const s = doc.redo.pop();
  doc.undo.push(snapshot(s.label));
  restoreSnapshot(s); markDirty(); refreshAll();
  toast('Rétablir : ' + s.label);
}

/* ======================================================================
 * Rendu
 * ==================================================================== */
const view = $('#view');
const vctx = view.getContext('2d');
const viewport = $('#viewport');
let checker = null;
(function makeChecker() {
  const c = makeCanvas(16, 16), x = c.getContext('2d');
  x.fillStyle = '#ffffff'; x.fillRect(0, 0, 16, 16);
  x.fillStyle = '#cccccc'; x.fillRect(0, 0, 8, 8); x.fillRect(8, 8, 8, 8);
  checker = vctx.createPattern(c, 'repeat');
})();

let renderQueued = false;
function requestRender(content = true) {
  if (content) compDirty = true;
  if (!renderQueued) { renderQueued = true; requestAnimationFrame(render); }
}
const stroke = { active: false, canvas: null, ctx: null, opacity: 1, erase: false, last: null, carry: 0 };
let strokeComp = null;

function compose() {
  compCtx.clearRect(0, 0, doc.w, doc.h);
  doc.layers.forEach((l, i) => {
    if (!l.visible) return;
    let src = l.canvas;
    if (i === doc.active && stroke.active) {
      if (!strokeComp || strokeComp.width !== doc.w || strokeComp.height !== doc.h) strokeComp = makeCanvas(doc.w, doc.h);
      const s = strokeComp.getContext('2d');
      s.globalCompositeOperation = 'source-over'; s.globalAlpha = 1;
      s.clearRect(0, 0, doc.w, doc.h);
      s.drawImage(l.canvas, 0, 0);
      s.globalAlpha = stroke.opacity;
      s.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
      s.drawImage(stroke.canvas, 0, 0);
      s.globalAlpha = 1; s.globalCompositeOperation = 'source-over';
      src = strokeComp;
    }
    compCtx.globalAlpha = l.opacity;
    compCtx.globalCompositeOperation = l.blend;
    compCtx.drawImage(src, 0, 0);
  });
  compCtx.globalAlpha = 1; compCtx.globalCompositeOperation = 'source-over';
  compDirty = false;
}

function render() {
  renderQueued = false;
  const dpr = window.devicePixelRatio || 1;
  vctx.setTransform(1, 0, 0, 1, 0, 0);
  vctx.clearRect(0, 0, view.width, view.height);
  if (!doc) return;
  if (compDirty) compose();
  vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = doc.w * zoom, h = doc.h * zoom;
  vctx.save();
  vctx.shadowColor = 'rgba(0,0,0,.6)'; vctx.shadowBlur = 18;
  vctx.fillStyle = '#fff'; vctx.fillRect(panX, panY, w, h);
  vctx.restore();
  vctx.save(); vctx.translate(panX, panY); vctx.fillStyle = checker; vctx.fillRect(0, 0, w, h); vctx.restore();
  vctx.imageSmoothingEnabled = zoom < 2;
  vctx.imageSmoothingQuality = 'high';
  vctx.drawImage(comp, panX, panY, w, h);

  // Grille de pixels au fort zoom
  if (zoom >= 12) {
    vctx.beginPath();
    const x0 = Math.max(0, Math.floor(-panX / zoom)), x1 = Math.min(doc.w, Math.ceil((view.width / dpr - panX) / zoom));
    const y0 = Math.max(0, Math.floor(-panY / zoom)), y1 = Math.min(doc.h, Math.ceil((view.height / dpr - panY) / zoom));
    for (let x = x0; x <= x1; x++) { vctx.moveTo(Math.round(panX + x * zoom) + .5, panY + y0 * zoom); vctx.lineTo(Math.round(panX + x * zoom) + .5, panY + y1 * zoom); }
    for (let y = y0; y <= y1; y++) { vctx.moveTo(panX + x0 * zoom, Math.round(panY + y * zoom) + .5); vctx.lineTo(panX + x1 * zoom, Math.round(panY + y * zoom) + .5); }
    vctx.strokeStyle = 'rgba(128,128,128,.35)'; vctx.lineWidth = 1; vctx.stroke();
  }

  vctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * panX, dpr * panY);
  drawOverlay();
}

function selPath(ctx, s) {
  ctx.beginPath();
  if (s.shape === 'ellipse') ctx.ellipse(s.x + s.w / 2, s.y + s.h / 2, Math.max(.5, s.w / 2), Math.max(.5, s.h / 2), 0, 0, Math.PI * 2);
  else ctx.rect(s.x, s.y, s.w, s.h);
}
function clipSel(ctx, s = doc.sel) { if (s) { selPath(ctx, s); ctx.clip(); } }
function inSel(x, y) {
  const s = doc.sel; if (!s) return true;
  if (s.shape === 'ellipse') { const rx = s.w / 2, ry = s.h / 2, dx = (x - s.x - rx) / rx, dy = (y - s.y - ry) / ry; return dx * dx + dy * dy <= 1; }
  return x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h;
}

function drawAnts(s) {
  const lw = 1 / zoom;
  selPath(vctx, s);
  vctx.lineWidth = lw;
  vctx.setLineDash([]); vctx.strokeStyle = '#000'; vctx.stroke();
  vctx.setLineDash([4 * lw, 4 * lw]); vctx.lineDashOffset = -antsOffset * lw; vctx.strokeStyle = '#fff'; vctx.stroke();
  vctx.setLineDash([]);
}

function drawOverlay() {
  if (doc.sel) drawAnts(doc.sel);
  const d = drag;
  if (d && d.preview) d.preview(vctx);
  if (hover && (currentTool === 'brush' || currentTool === 'eraser') && !spaceDown) {
    const r = opts[currentTool].size / 2;
    vctx.lineWidth = 1 / zoom;
    vctx.beginPath(); vctx.arc(hover.x, hover.y, Math.max(r, .5), 0, Math.PI * 2);
    vctx.strokeStyle = 'rgba(0,0,0,.8)'; vctx.stroke();
    vctx.beginPath(); vctx.arc(hover.x, hover.y, Math.max(r - 1 / zoom, .3), 0, Math.PI * 2);
    vctx.strokeStyle = 'rgba(255,255,255,.8)'; vctx.stroke();
  }
}

setInterval(() => { if (doc && doc.sel) { antsOffset = (antsOffset + 1) % 8; requestRender(false); } }, 110);

function resizeView() {
  const r = viewport.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  view.width = Math.max(1, Math.round(r.width * dpr)); view.height = Math.max(1, Math.round(r.height * dpr));
  view.style.width = r.width + 'px'; view.style.height = r.height + 'px';
  requestRender(false);
}
new ResizeObserver(resizeView).observe(viewport);

/* ---------- Zoom ---------- */
function fitView() {
  if (!doc) return;
  const r = viewport.getBoundingClientRect();
  zoom = Math.min((r.width - 60) / doc.w, (r.height - 60) / doc.h, 1);
  if (!isFinite(zoom) || zoom <= 0) zoom = 1;
  panX = Math.round((r.width - doc.w * zoom) / 2); panY = Math.round((r.height - doc.h * zoom) / 2);
  requestRender(false); updateStatus();
}
function zoomAt(sx, sy, z) {
  z = clamp(z, 0.02, 64);
  const dx = (sx - panX) / zoom, dy = (sy - panY) / zoom;
  zoom = z; panX = sx - dx * zoom; panY = sy - dy * zoom;
  requestRender(false); updateStatus();
}
function zoomCenter(f) { const r = viewport.getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, zoom * f); }
function zoom100() {
  const r = viewport.getBoundingClientRect(); zoom = 1;
  panX = Math.round((r.width - doc.w) / 2); panY = Math.round((r.height - doc.h) / 2);
  requestRender(false); updateStatus();
}

/* ======================================================================
 * Outils
 * ==================================================================== */
const ICONS = {
  move: '<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>',
  select: '<rect x="4" y="5" width="16" height="14" stroke-dasharray="3 2.5"/>',
  brush: '<path d="M19 3l2 2-9.5 9.5-2-2z"/><path d="M9.5 12.5c-2.5 0-4 1.6-4 4 0 1.2-.8 2-2 2.2 2.2 1.8 6 1.6 7.6-.2 1-1.2 1.3-2.6.4-4z"/>',
  eraser: '<path d="M15 4l5 5-10 10H6l-3-3z"/><path d="M9 10l5 5M11 19h10"/>',
  fill: '<path d="M4.5 11.5L11 5l7 7-6.5 6.5a2 2 0 0 1-2.8 0L4.5 14.3a2 2 0 0 1 0-2.8zM4.5 12h13.5"/><path d="M20 15s1.8 2.4 1.8 3.6a1.8 1.8 0 0 1-3.6 0c0-1.2 1.8-3.6 1.8-3.6z"/>',
  gradient: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 5v14" stroke-dasharray="1.5 2"/><path d="M13 5v14" stroke-dasharray="1 3.5"/>',
  eyedropper: '<path d="M14 6l4 4M16.5 3.5a2.1 2.1 0 0 1 3 3L17 9l-2-2z"/><path d="M15 8l-9 9-2 3 3-2 9-9"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  shape: '<rect x="3" y="9" width="10" height="11" rx="1"/><circle cx="16" cy="8" r="5"/>',
  hand: '<path d="M8 13V6a1.5 1.5 0 0 1 3 0v5M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V6a1.5 1.5 0 0 1 3 0v6M17 10a1.5 1.5 0 0 1 3 0v4a7 7 0 0 1-7 7h-.5a7 7 0 0 1-5.8-3.1L4 14.5a1.5 1.5 0 0 1 2.5-1.7L8 15"/>',
  zoom: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21M7.5 10.5h6M10.5 7.5v6"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>'
};
const TOOLS = [
  { id: 'move', name: 'Déplacement', key: 'V' },
  { id: 'select', name: 'Sélection', key: 'M' },
  { sep: true },
  { id: 'brush', name: 'Pinceau', key: 'B' },
  { id: 'eraser', name: 'Gomme', key: 'E' },
  { id: 'fill', name: 'Pot de peinture', key: 'G' },
  { id: 'gradient', name: 'Dégradé', key: 'G' },
  { id: 'eyedropper', name: 'Pipette', key: 'I' },
  { sep: true },
  { id: 'text', name: 'Texte', key: 'T' },
  { id: 'shape', name: 'Formes', key: 'U' },
  { sep: true },
  { id: 'hand', name: 'Main', key: 'H' },
  { id: 'zoom', name: 'Zoom', key: 'Z' }
];
const TOOL_HINTS = {
  move: 'Glisser pour déplacer le calque, ou le contenu de la sélection.',
  select: 'Glisser pour sélectionner. Maj = carré/cercle. Clic simple = désélectionner.',
  eyedropper: 'Clic = couleur de premier plan · Alt+clic = couleur d\'arrière-plan.',
  text: 'Cliquer sur l\'image pour ajouter un texte (crée un nouveau calque).',
  hand: 'Glisser pour déplacer la vue. Astuce : maintenir Espace avec n\'importe quel outil.',
  zoom: 'Clic = zoom avant · Alt+clic = zoom arrière · molette = zoom.'
};

function buildToolbar() {
  const t = $('#tools');
  TOOLS.forEach(tl => {
    if (tl.sep) { const s = document.createElement('div'); s.className = 'tsep'; t.appendChild(s); return; }
    const b = document.createElement('button');
    b.className = 'tool'; b.dataset.tool = tl.id; b.title = `${tl.name} (${tl.key})`;
    b.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[tl.id]}</svg>`;
    b.onclick = () => setTool(tl.id);
    t.appendChild(b);
  });
  const mc = document.createElement('div'); mc.id = 'mini-colors';
  mc.innerHTML = '<div class="sw" id="mini-fg"></div><div class="sw" id="mini-bg"></div>';
  t.appendChild(mc);
  $('#mini-fg').onclick = () => $('#picker-fg').click();
  $('#mini-bg').onclick = () => $('#picker-bg').click();
}
function setTool(id) {
  currentTool = id;
  $$('.tool').forEach(b => b.classList.toggle('active', b.dataset.tool === id));
  buildOptions();
  updateCursor();
  requestRender(false);
}
function updateCursor() {
  const c = spaceDown || currentTool === 'hand' ? 'grab' : currentTool === 'move' ? 'move' : currentTool === 'zoom' ? 'zoom-in' :
    currentTool === 'text' ? 'text' : (currentTool === 'brush' || currentTool === 'eraser') ? 'none' : 'crosshair';
  view.style.cursor = c;
}

/* ---------- Barre d'options ---------- */
function buildOptions() {
  const el = $('#options');
  const tool = TOOLS.find(t => t.id === currentTool);
  const o = opts[currentTool];
  const range = (k, label, min, max, unit = '') =>
    `<label>${label} <input type="range" data-k="${k}" min="${min}" max="${max}" value="${o[k]}"><input type="number" data-k="${k}" min="${min}" max="${max}" value="${o[k]}">${unit}</label>`;
  const check = (k, label) => `<label><input type="checkbox" data-k="${k}" ${o[k] ? 'checked' : ''}> ${label}</label>`;
  const select = (k, label, list) => `<label>${label} <select data-k="${k}">${list.map(([v, l]) => `<option value="${v}" ${o[k] === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
  let html = `<span class="tname">${tool.name}</span>`;
  switch (currentTool) {
    case 'brush': case 'eraser':
      html += range('size', 'Taille', 1, 500, 'px') + range('opacity', 'Opacité', 1, 100, '%') + range('hardness', 'Dureté', 0, 100, '%');
      html += '<span class="hint">[ et ] pour la taille · Maj+clic = ligne droite</span>';
      break;
    case 'fill':
      html += range('tolerance', 'Tolérance', 0, 255) + check('contiguous', 'Pixels contigus') + check('allLayers', 'Échantillonner tous les calques');
      break;
    case 'select':
      html += select('shape', 'Forme', [['rect', 'Rectangle'], ['ellipse', 'Ellipse']]) + `<button data-act="selectAll">Tout</button><button data-act="deselect">Désélectionner</button><button data-act="crop">Recadrer</button>`;
      html += `<span class="hint">${TOOL_HINTS.select}</span>`;
      break;
    case 'shape':
      html += select('kind', 'Forme', [['rect', 'Rectangle'], ['round', 'Rectangle arrondi'], ['ellipse', 'Ellipse'], ['line', 'Ligne'], ['arrow', 'Flèche']])
        + check('fill', 'Remplir (1er plan)') + check('stroke', 'Contour (arr.-plan)') + range('width', 'Épaisseur', 1, 100, 'px') + check('newLayer', 'Nouveau calque');
      break;
    case 'gradient':
      html += select('type', 'Type', [['linear', 'Linéaire'], ['radial', 'Radial']]) + select('mode', 'Couleurs', [['fgbg', '1er plan → arrière-plan'], ['fgtr', '1er plan → transparent']]);
      html += '<span class="hint">Glisser pour tracer le dégradé (limité à la sélection).</span>';
      break;
    case 'zoom':
      html += `<button data-act="zoom100">100 %</button><button data-act="fit">Ajuster</button><button data-act="zoomIn">+</button><button data-act="zoomOut">−</button><span class="hint">${TOOL_HINTS.zoom}</span>`;
      break;
    default:
      html += `<span class="hint">${TOOL_HINTS[currentTool] || ''}</span>`;
  }
  el.innerHTML = html;
  el.querySelectorAll('[data-k]').forEach(inp => {
    const k = inp.dataset.k;
    const ev = inp.type === 'checkbox' || inp.tagName === 'SELECT' ? 'change' : 'input';
    inp.addEventListener(ev, () => {
      o[k] = inp.type === 'checkbox' ? inp.checked : inp.tagName === 'SELECT' ? inp.value : clamp(+inp.value || 0, +inp.min, +inp.max);
      el.querySelectorAll(`[data-k="${k}"]`).forEach(x => { if (x !== inp && x.type !== 'checkbox') x.value = o[k]; });
      requestRender(false);
    });
  });
  bindActs(el);
}
function syncOption(k) { $$(`#options [data-k="${k}"]`).forEach(x => x.value = opts[currentTool][k]); }

/* ---------- Gestion souris ---------- */
let drag = null;
function docPoint(e) {
  const r = view.getBoundingClientRect();
  return { x: (e.clientX - r.left - panX) / zoom, y: (e.clientY - r.top - panY) / zoom, sx: e.clientX - r.left, sy: e.clientY - r.top, p: e.pointerType === 'pen' ? (e.pressure || .5) : 1 };
}
function requireEditable() {
  const l = L();
  if (!l.visible) { toast('Le calque actif est masqué.'); return false; }
  return true;
}

view.addEventListener('pointerdown', e => {
  if (!doc) return;
  closeMenus();
  view.setPointerCapture(e.pointerId);
  const p = docPoint(e);
  if (spaceDown || currentTool === 'hand' || e.button === 1) {
    drag = { kind: 'pan', sx: p.sx, sy: p.sy, px: panX, py: panY };
    view.style.cursor = 'grabbing';
    return;
  }
  if (e.button !== 0) return;
  const t = toolImpl[currentTool];
  if (t && t.down) drag = t.down(p, e) || null;
});
view.addEventListener('pointermove', e => {
  if (!doc) return;
  const p = docPoint(e);
  hover = p;
  $('#st-pos').textContent = `${Math.floor(p.x)}, ${Math.floor(p.y)}`;
  if (drag) {
    if (drag.kind === 'pan') { panX = drag.px + p.sx - drag.sx; panY = drag.py + p.sy - drag.sy; requestRender(false); return; }
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    if (drag.move) for (const ce of (evs.length ? evs : [e])) drag.move(docPoint(ce), ce);
  }
  requestRender(false);
});
function endDrag(e) {
  if (!drag) return;
  const d = drag; drag = null;
  if (d.kind === 'pan') { updateCursor(); return; }
  if (d.up) d.up(docPoint(e), e);
  requestRender();
}
view.addEventListener('pointerup', endDrag);
view.addEventListener('pointercancel', endDrag);
view.addEventListener('pointerleave', () => { hover = null; requestRender(false); });
view.addEventListener('wheel', e => {
  if (!doc) return;
  e.preventDefault();
  const p = docPoint(e);
  if (e.shiftKey && !e.ctrlKey) { panX -= e.deltaY; requestRender(false); return; }
  const f = Math.exp(-e.deltaY * 0.0015 * (e.deltaMode === 1 ? 30 : 1));
  zoomAt(p.sx, p.sy, zoom * f);
}, { passive: false });
view.addEventListener('contextmenu', e => e.preventDefault());

function constrain(a, b, e, square) {
  let x = b.x, y = b.y;
  if (e.shiftKey && square) {
    const s = Math.max(Math.abs(x - a.x), Math.abs(y - a.y));
    x = a.x + Math.sign(x - a.x || 1) * s; y = a.y + Math.sign(y - a.y || 1) * s;
  } else if (e.shiftKey) {
    const ang = Math.round(Math.atan2(y - a.y, x - a.x) / (Math.PI / 4)) * (Math.PI / 4), len = Math.hypot(x - a.x, y - a.y);
    x = a.x + Math.cos(ang) * len; y = a.y + Math.sin(ang) * len;
  }
  return { x, y };
}
function rectFrom(a, b) { return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) }; }

/* ---------- Pinceau / gomme ---------- */
let lastStrokeEnd = null;
function dab(q) {
  const o = stroke.o;
  const c = stroke.ctx, r = Math.max(.5, o.size / 2 * q.p), hard = o.hardness / 100;
  const col = stroke.erase ? '#000000' : stroke.color;
  c.save();
  clipSel(c);
  c.beginPath(); c.arc(q.x, q.y, r, 0, Math.PI * 2);
  if (hard >= .99) c.fillStyle = col;
  else {
    const g = c.createRadialGradient(q.x, q.y, r * hard, q.x, q.y, r);
    g.addColorStop(0, rgba(col, 1)); g.addColorStop(1, rgba(col, 0));
    c.fillStyle = g;
  }
  c.fill();
  c.restore();
}
const brushSpacing = o => Math.max(.5, o.size * (o.hardness >= 99 ? .1 : .06));
function strokeTo(p) {
  const a = stroke.last, dx = p.x - a.x, dy = p.y - a.y, dist = Math.hypot(dx, dy);
  if (dist === 0) return;
  const sp = brushSpacing(stroke.o);
  let t = stroke.carry;
  while (t <= dist) {
    const k = t / dist;
    dab({ x: a.x + dx * k, y: a.y + dy * k, p: a.p + (p.p - a.p) * k });
    t += sp;
  }
  stroke.carry = t - dist;
  stroke.last = p;
}
function beginStroke(erase, o, color) {
  if (!stroke.canvas || stroke.canvas.width !== doc.w || stroke.canvas.height !== doc.h) { stroke.canvas = makeCanvas(doc.w, doc.h); stroke.ctx = stroke.canvas.getContext('2d'); }
  stroke.ctx.clearRect(0, 0, doc.w, doc.h);
  stroke.erase = erase; stroke.o = { size: o.size, hardness: o.hardness };
  stroke.opacity = o.opacity / 100; stroke.color = color;
}
function commitStroke() {
  const c = L().ctx;
  c.save(); c.globalAlpha = stroke.opacity; c.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
  c.drawImage(stroke.canvas, 0, 0); c.restore();
  stroke.active = false;
}
// Rejoue un coup de pinceau enregistré
function doStroke(p) {
  if (!p.pts || !p.pts.length) return;
  pushHistory(p.erase ? 'Gomme' : 'Pinceau');
  beginStroke(p.erase, p, p.color);
  const pts = p.pts.map(([x, y, pr]) => ({ x, y, p: pr ?? 1 }));
  stroke.last = pts[0]; dab(pts[0]); stroke.carry = brushSpacing(stroke.o);
  for (let i = 1; i < pts.length; i++) strokeTo(pts[i]);
  commitStroke();
  refreshLayersThumbs();
  rec('stroke', p);
}
function paintTool(erase) {
  return {
    down(p, e) {
      if (!requireEditable()) return;
      pushHistory(erase ? 'Gomme' : 'Pinceau');
      const o = { ...opts[erase ? 'eraser' : 'brush'] };
      beginStroke(erase, o, fg);
      stroke.active = true;
      const pts = [];
      const add = q => pts.push([Math.round(q.x * 10) / 10, Math.round(q.y * 10) / 10, Math.round(q.p * 100) / 100]);
      if (e.shiftKey && lastStrokeEnd) { stroke.last = { ...lastStrokeEnd, p: p.p }; add(stroke.last); stroke.carry = 0; dab(stroke.last); strokeTo(p); }
      else { stroke.last = p; dab(p); stroke.carry = brushSpacing(o); }
      add(p);
      requestRender();
      return {
        move(q) { strokeTo(q); add(q); requestRender(); },
        up(q) {
          strokeTo(q); add(q);
          commitStroke(); lastStrokeEnd = q;
          refreshLayersThumbs();
          rec('stroke', { erase, size: o.size, opacity: o.opacity, hardness: o.hardness, color: fg, pts });
        }
      };
    }
  };
}

/* ---------- Remplissage ---------- */
function floodFill(x0, y0, o = opts.fill, color = fg) {
  const w = doc.w, h = doc.h;
  x0 = Math.floor(x0); y0 = Math.floor(y0);
  if (x0 < 0 || y0 < 0 || x0 >= w || y0 >= h || !inSel(x0, y0)) return;
  let srcData;
  if (o.allLayers) { if (compDirty) compose(); srcData = compCtx.getImageData(0, 0, w, h).data; }
  else srcData = L().ctx.getImageData(0, 0, w, h).data;
  const d = srcData, tol = o.tolerance, k0 = (y0 * w + x0) * 4;
  const r0 = d[k0], g0 = d[k0 + 1], b0 = d[k0 + 2], a0 = d[k0 + 3];
  const match = i => { const k = i * 4; return Math.abs(d[k] - r0) <= tol && Math.abs(d[k + 1] - g0) <= tol && Math.abs(d[k + 2] - b0) <= tol && Math.abs(d[k + 3] - a0) <= tol; };
  const mask = new Uint8Array(w * h);
  if (o.contiguous) {
    const stack = [x0, y0];
    while (stack.length) {
      const y = stack.pop(), x = stack.pop();
      let xl = x; while (xl >= 0 && !mask[y * w + xl] && match(y * w + xl)) xl--; xl++;
      let xr = x; while (xr < w && !mask[y * w + xr] && match(y * w + xr)) xr++;
      for (let i = xl; i < xr; i++) mask[y * w + i] = 1;
      for (const ny of [y - 1, y + 1]) {
        if (ny < 0 || ny >= h) continue;
        let run = false;
        for (let i = xl; i < xr; i++) {
          const idx = ny * w + i;
          if (!mask[idx] && match(idx)) { if (!run) { stack.push(i, ny); run = true; } } else run = false;
        }
      }
    }
  } else for (let i = 0; i < w * h; i++) if (match(i)) mask[i] = 1;
  const out = new ImageData(w, h), od = out.data, c = hexToRgb(color);
  for (let i = 0; i < w * h; i++) if (mask[i]) { const k = i * 4; od[k] = c.r; od[k + 1] = c.g; od[k + 2] = c.b; od[k + 3] = 255; }
  const tmp = makeCanvas(w, h); tmp.getContext('2d').putImageData(out, 0, 0);
  pushHistory('Pot de peinture');
  const ctx = L().ctx; ctx.save(); clipSel(ctx); ctx.drawImage(tmp, 0, 0); ctx.restore();
  refreshLayersThumbs();
  rec('fill', { x: x0, y: y0, color, tolerance: o.tolerance, contiguous: o.contiguous, allLayers: o.allLayers });
}
function doFill(p) { floodFill(p.x, p.y, p, p.color); }

/* ---------- Sélection / déplacement / formes / dégradé (versions rejouables) ---------- */
function doSelect(s) { doc.sel = { ...s }; delete doc.sel.dw; delete doc.sel.dh; requestRender(false); updateStatus(); rec('select', { shape: s.shape, x: s.x, y: s.y, w: s.w, h: s.h }); }
function doMove(dx, dy) {
  pushHistory('Déplacement');
  const layer = L(), orig = cloneCanvas(layer.canvas), c = layer.ctx;
  c.clearRect(0, 0, doc.w, doc.h);
  if (doc.sel) {
    const s = doc.sel;
    c.drawImage(orig, 0, 0);
    c.save(); clipSel(c, s); c.clearRect(0, 0, doc.w, doc.h); c.restore();
    const f = makeCanvas(doc.w, doc.h), fc = f.getContext('2d'); fc.save(); clipSel(fc, s); fc.drawImage(orig, 0, 0); fc.restore();
    c.drawImage(f, dx, dy); doc.sel = { ...s, x: s.x + dx, y: s.y + dy };
  } else c.drawImage(orig, dx, dy);
  refreshLayersThumbs(); requestRender();
  rec('move', { dx, dy });
}
function drawShape(ctx, p) {
  const o = p.o, a = p.a, b = p.b;
  ctx.save();
  ctx.lineWidth = o.width; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.fillStyle = p.fg; ctx.strokeStyle = (o.kind === 'line' || o.kind === 'arrow') ? p.fg : p.bg;
  const r = rectFrom(a, b);
  ctx.beginPath();
  if (o.kind === 'rect') ctx.rect(r.x, r.y, r.w, r.h);
  else if (o.kind === 'round') ctx.roundRect(r.x, r.y, r.w, r.h, Math.min(r.w, r.h) * .18);
  else if (o.kind === 'ellipse') ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2);
  if (o.kind === 'line' || o.kind === 'arrow') {
    ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    if (o.kind === 'arrow') {
      const ang = Math.atan2(b.y - a.y, b.x - a.x), s = Math.max(10, o.width * 3.5);
      ctx.beginPath(); ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - s * Math.cos(ang - .45), b.y - s * Math.sin(ang - .45));
      ctx.lineTo(b.x - s * Math.cos(ang + .45), b.y - s * Math.sin(ang + .45));
      ctx.closePath(); ctx.fill();
    }
  } else { if (o.fill) ctx.fill(); if (o.stroke) ctx.stroke(); }
  ctx.restore();
}
function doShape(p) {
  pushHistory('Forme');
  if (p.o.newLayer) insertLayer(createLayer('Forme ' + (doc.layers.length + 1), doc.w, doc.h));
  const c = L().ctx; c.save(); clipSel(c); drawShape(c, p); c.restore();
  refreshAll();
  rec('shape', p);
}
function doGradient(p) {
  const a = p.a, b = p.b, len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1) return;
  pushHistory('Dégradé');
  const c = L().ctx;
  const g = p.type === 'radial' ? c.createRadialGradient(a.x, a.y, 0, a.x, a.y, len) : c.createLinearGradient(a.x, a.y, b.x, b.y);
  g.addColorStop(0, p.fg); g.addColorStop(1, p.mode === 'fgtr' ? rgba(p.fg, 0) : p.bg);
  c.save(); clipSel(c); c.fillStyle = g; c.fillRect(0, 0, doc.w, doc.h); c.restore();
  refreshLayersThumbs();
  rec('gradient', p);
}
function doText(p) {
  pushHistory('Texte');
  const layer = createLayer('T : ' + p.text.split('\n')[0].slice(0, 24), doc.w, doc.h);
  insertLayer(layer);
  const c = layer.ctx;
  c.font = `${p.italic ? 'italic ' : ''}${p.bold ? 'bold ' : ''}${p.size}px "${p.font}"`;
  c.fillStyle = p.color; c.textBaseline = 'top'; c.textAlign = p.align;
  if (p.shadow) { c.shadowColor = 'rgba(0,0,0,.55)'; c.shadowBlur = p.size * .12; c.shadowOffsetX = c.shadowOffsetY = Math.max(1, p.size * .06); }
  p.text.split('\n').forEach((line, i) => c.fillText(line, p.x, p.y + i * p.size * 1.2));
  refreshAll();
  rec('text', p);
}

/* ---------- Implémentation des outils ---------- */
const toolImpl = {
  brush: paintTool(false),
  eraser: paintTool(true),

  fill: { down(p) { if (requireEditable()) { floodFill(p.x, p.y); requestRender(); } } },

  eyedropper: {
    down(p, e) {
      const pick = (q, ev) => {
        const x = Math.floor(q.x), y = Math.floor(q.y);
        if (x < 0 || y < 0 || x >= doc.w || y >= doc.h) return;
        if (compDirty) compose();
        const d = compCtx.getImageData(x, y, 1, 1).data;
        if (d[3] === 0) return;
        const hex = rgbToHex(d[0], d[1], d[2]);
        if (ev.altKey) setBg(hex); else setFg(hex);
      };
      pick(p, e);
      return { move: pick };
    }
  },

  select: {
    down(p) {
      const a = { x: Math.round(p.x), y: Math.round(p.y) };
      let r = null;
      const shape = opts.select.shape;
      return {
        move(q, e) {
          const b = constrain(a, { x: Math.round(q.x), y: Math.round(q.y) }, e, true);
          r = rectFrom(a, b); r.shape = shape;
        },
        preview(ctx) { if (r) drawAnts(r); },
        up() {
          if (!r || r.w < 1 || r.h < 1) { if (doc.sel) deselect(); }
          else {
            const x0 = clamp(r.x, 0, doc.w), y0 = clamp(r.y, 0, doc.h), x1 = clamp(r.x + r.w, 0, doc.w), y1 = clamp(r.y + r.h, 0, doc.h);
            if (x1 - x0 >= 1 && y1 - y0 >= 1) doSelect(shape === 'rect' ? { shape, x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : r);
            else deselect();
          }
          updateStatus();
        }
      };
    }
  },

  move: {
    down(p) {
      if (!requireEditable()) return;
      pushHistory('Déplacement');
      const layer = L(), orig = cloneCanvas(layer.canvas), sel0 = doc.sel ? { ...doc.sel } : null;
      let base = null, float = null, dx = 0, dy = 0;
      if (sel0) {
        float = makeCanvas(doc.w, doc.h);
        const f = float.getContext('2d'); f.save(); clipSel(f, sel0); f.drawImage(orig, 0, 0); f.restore();
        base = cloneCanvas(orig);
        const b = base.getContext('2d'); b.save(); clipSel(b, sel0); b.clearRect(0, 0, doc.w, doc.h); b.restore();
      }
      return {
        move(q) {
          dx = Math.round(q.x - p.x); dy = Math.round(q.y - p.y); const c = layer.ctx;
          c.clearRect(0, 0, doc.w, doc.h);
          if (float) { c.drawImage(base, 0, 0); c.drawImage(float, dx, dy); doc.sel = { ...sel0, x: sel0.x + dx, y: sel0.y + dy }; }
          else c.drawImage(orig, dx, dy);
          requestRender();
        },
        up() { refreshLayersThumbs(); if (dx || dy) rec('move', { dx, dy }); }
      };
    }
  },

  shape: {
    down(p) {
      const o = { ...opts.shape };
      if (!o.fill && !o.stroke && o.kind !== 'line' && o.kind !== 'arrow') { toast('Active « Remplir » ou « Contour ».'); return; }
      const a = { x: p.x, y: p.y }; let b = a;
      const params = () => ({ a: { ...a }, b: { ...b }, o, fg, bg });
      return {
        move(q, e) { b = constrain(a, q, e, o.kind !== 'line' && o.kind !== 'arrow'); },
        preview(ctx) { if (b !== a) drawShape(ctx, params()); },
        up() { if (Math.hypot(b.x - a.x, b.y - a.y) >= 1) doShape(params()); }
      };
    }
  },

  gradient: {
    down(p) {
      if (!requireEditable()) return;
      const a = { x: p.x, y: p.y }; let b = a;
      return {
        move(q, e) { b = constrain(a, q, e, false); },
        preview(ctx) {
          ctx.save(); ctx.lineWidth = 1.5 / zoom; ctx.strokeStyle = '#fff'; ctx.setLineDash([5 / zoom, 3 / zoom]);
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          ctx.fillStyle = '#fff'; [a, b].forEach(pt => { ctx.beginPath(); ctx.arc(pt.x, pt.y, 3.5 / zoom, 0, 7); ctx.fill(); });
          ctx.restore();
        },
        up() { doGradient({ a: { ...a }, b: { ...b }, type: opts.gradient.type, mode: opts.gradient.mode, fg, bg }); }
      };
    }
  },

  text: { down(p) { addText(p.x, p.y); } },

  zoom: { down(p, e) { zoomAt(p.sx, p.sy, zoom * (e.altKey ? 1 / 1.5 : 1.5)); } }
};

async function addText(x, y) {
  const o = opts.text;
  const fonts = ['Arial', 'Segoe UI', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Georgia', 'Times New Roman', 'Courier New', 'Consolas', 'Impact', 'Comic Sans MS'];
  const v = await showDialog({
    title: 'Ajouter du texte',
    fields: [
      { id: 'text', label: 'Texte', type: 'textarea', value: '' },
      { id: 'font', label: 'Police', type: 'select', value: o.font, options: fonts.map(f => [f, f]) },
      { id: 'size', label: 'Taille (px)', type: 'number', value: o.size, min: 4, max: 2000 },
      { id: 'color', label: 'Couleur', type: 'color', value: fg },
      { id: 'align', label: 'Alignement', type: 'select', value: 'left', options: [['left', 'Gauche'], ['center', 'Centré'], ['right', 'Droite']] },
      { id: 'bold', label: 'Gras', type: 'checkbox', value: o.bold },
      { id: 'italic', label: 'Italique', type: 'checkbox', value: o.italic },
      { id: 'shadow', label: 'Ombre portée', type: 'checkbox', value: false }
    ]
  });
  if (!v || !v.text.trim()) return;
  Object.assign(o, { font: v.font, size: v.size, bold: v.bold, italic: v.italic });
  doText({ x, y, ...v });
}

/* ======================================================================
 * Opérations sur les calques
 * ==================================================================== */
function insertLayer(layer, index = doc.active + 1) {
  doc.layers.splice(index, 0, layer);
  doc.active = index;
}
function layerNew() { if (!doc) return; pushHistory('Nouveau calque'); insertLayer(createLayer('Calque ' + (doc.layers.length + 1), doc.w, doc.h)); refreshAll(); rec('layerNew'); }
function layerDuplicate() {
  if (!doc) return;
  pushHistory('Dupliquer le calque');
  const s = L(), n = createLayer(s.name + ' copie', doc.w, doc.h);
  Object.assign(n, { opacity: s.opacity, blend: s.blend, visible: s.visible });
  n.ctx.drawImage(s.canvas, 0, 0); insertLayer(n); refreshAll();
  rec('layerDuplicate');
}
function layerDelete() {
  if (!doc) return;
  if (doc.layers.length === 1) { pushHistory('Effacer le calque'); L().ctx.clearRect(0, 0, doc.w, doc.h); refreshAll(); rec('layerDelete'); return; }
  pushHistory('Supprimer le calque');
  doc.layers.splice(doc.active, 1); doc.active = clamp(doc.active - 1, 0, doc.layers.length - 1); refreshAll();
  rec('layerDelete');
}
function layerMove(dir) {
  if (!doc) return;
  const i = doc.active, j = i + dir;
  if (j < 0 || j >= doc.layers.length) return;
  pushHistory('Ordre des calques');
  [doc.layers[i], doc.layers[j]] = [doc.layers[j], doc.layers[i]]; doc.active = j; refreshAll();
  rec('layerMove', { dir });
}
function layerMerge() {
  if (!doc || doc.active === 0) return;
  pushHistory('Fusionner vers le bas');
  const up = L(), down = doc.layers[doc.active - 1];
  if (up.visible) {
    const c = down.ctx; c.save(); c.globalAlpha = up.opacity; c.globalCompositeOperation = up.blend; c.drawImage(up.canvas, 0, 0); c.restore();
  }
  doc.layers.splice(doc.active, 1); doc.active--; refreshAll();
  rec('layerMerge');
}
function flatten() {
  if (!doc) return;
  pushHistory('Aplatir l\'image');
  compose();
  const l = createLayer('Arrière-plan', doc.w, doc.h); l.ctx.drawImage(comp, 0, 0);
  doc.layers = [l]; doc.active = 0; refreshAll();
  rec('flatten');
}
function mergeVisible() {
  if (!doc) return;
  pushHistory('Fusionner les calques visibles');
  compose();
  const l = createLayer('Fusion', doc.w, doc.h); l.ctx.drawImage(comp, 0, 0);
  doc.layers = doc.layers.filter(x => !x.visible); doc.layers.push(l); doc.active = doc.layers.length - 1; refreshAll();
  rec('mergeVisible');
}
function layerFlip(horizontal) {
  if (!doc) return;
  pushHistory(horizontal ? 'Symétrie horizontale du calque' : 'Symétrie verticale du calque');
  const l = L(), o = cloneCanvas(l.canvas), c = l.ctx;
  c.save(); c.clearRect(0, 0, doc.w, doc.h);
  if (horizontal) { c.translate(doc.w, 0); c.scale(-1, 1); } else { c.translate(0, doc.h); c.scale(1, -1); }
  c.drawImage(o, 0, 0); c.restore(); refreshAll();
  rec('layerFlip', { h: horizontal });
}
// Sélection du calque actif : enregistrée par position depuis le haut de la pile
function doLayerSelect(p) {
  const i = p.fromTop != null ? doc.layers.length - 1 - p.fromTop : p.index;
  doc.active = clamp(i, 0, doc.layers.length - 1); refreshAll();
  rec('layerSelect', { fromTop: doc.layers.length - 1 - doc.active });
}
function doLayerVisible(p) {
  const i = clamp(p.fromTop != null ? doc.layers.length - 1 - p.fromTop : doc.active, 0, doc.layers.length - 1), l = doc.layers[i];
  pushHistory(p.visible ? 'Afficher le calque' : 'Masquer le calque');
  l.visible = p.visible; refreshAll();
  rec('layerVisible', { fromTop: doc.layers.length - 1 - i, visible: p.visible });
}
function doLayerProps(p) {
  const l = L();
  pushHistory('Propriétés du calque');
  if (p.name) l.name = p.name;
  if (p.opacity != null) l.opacity = p.opacity / 100;
  if (p.blend) l.blend = p.blend;
  refreshAll();
  rec('layerProps', p);
}
async function layerRename(i = doc.active) {
  const l = doc.layers[i];
  const v = await showDialog({ title: 'Renommer le calque', fields: [{ id: 'name', label: 'Nom', type: 'text', value: l.name }] });
  if (v && v.name.trim()) { doc.active = i; doLayerProps({ name: v.name.trim() }); }
}
async function layerProps() {
  const l = L();
  const v = await showDialog({
    title: 'Propriétés du calque',
    fields: [
      { id: 'name', label: 'Nom', type: 'text', value: l.name },
      { id: 'opacity', label: 'Opacité', type: 'range', min: 0, max: 100, value: Math.round(l.opacity * 100) },
      { id: 'blend', label: 'Mode de fusion', type: 'select', value: l.blend, options: BLEND_MODES }
    ]
  });
  if (!v) return;
  doLayerProps({ name: v.name || l.name, opacity: v.opacity, blend: v.blend });
}


/* ======================================================================
 * Sélection, presse-papiers
 * ==================================================================== */
function selectAll() { if (!doc) return; doc.sel = { shape: 'rect', x: 0, y: 0, w: doc.w, h: doc.h }; requestRender(false); rec('selectAll'); }
function deselect() { if (!doc) return; doc.sel = null; requestRender(false); rec('deselect'); }
function selBounds() {
  const s = doc.sel;
  if (!s) return { x: 0, y: 0, w: doc.w, h: doc.h };
  const x0 = clamp(Math.floor(s.x), 0, doc.w), y0 = clamp(Math.floor(s.y), 0, doc.h);
  const x1 = clamp(Math.ceil(s.x + s.w), 0, doc.w), y1 = clamp(Math.ceil(s.y + s.h), 0, doc.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
function clearSelection() {
  if (!doc) return;
  pushHistory('Effacer');
  const c = L().ctx; c.save(); clipSel(c); c.clearRect(0, 0, doc.w, doc.h); c.restore(); refreshAll();
  rec('clear');
}
function fillSelection(color = fg) {
  if (!doc) return;
  pushHistory('Remplir');
  const c = L().ctx; c.save(); clipSel(c); c.fillStyle = color; c.fillRect(0, 0, doc.w, doc.h); c.restore(); refreshAll();
  rec('fillSel', { color });
}
function doStrokeSel(p) {
  if (!doc.sel) return;
  pushHistory('Contour');
  const c = L().ctx; c.save(); selPath(c, doc.sel); c.lineWidth = p.w; c.strokeStyle = p.c; c.stroke(); c.restore(); refreshAll();
  rec('strokeSel', p);
}
async function strokeSelection() {
  if (!doc || !doc.sel) { toast('Fais d\'abord une sélection.'); return; }
  const v = await showDialog({ title: 'Contour de la sélection', fields: [{ id: 'w', label: 'Épaisseur (px)', type: 'number', value: 4, min: 1, max: 200 }, { id: 'c', label: 'Couleur', type: 'color', value: fg }] });
  if (v) doStrokeSel(v);
}
function copySelection(merged = false) {
  if (!doc) return null;
  const b = selBounds(); if (b.w < 1 || b.h < 1) return null;
  if (merged && compDirty) compose();
  const src = merged ? comp : L().canvas;
  const out = makeCanvas(b.w, b.h), c = out.getContext('2d');
  c.translate(-b.x, -b.y); c.save(); clipSel(c); c.drawImage(src, 0, 0); c.restore();
  clipboard = { canvas: out, x: b.x, y: b.y, fresh: true };
  if (navigator.clipboard && window.ClipboardItem) {
    out.toBlob(blob => { navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).catch(() => {}); });
  }
  toast('Copié');
  return clipboard;
}
function cutSelection() { if (copySelection()) clearSelection(); }
function pasteCanvas(canvas, x, y, name = 'Collé') {
  if (!doc) { newDocument(canvas.width, canvas.height, null, 'Image collée'); x = 0; y = 0; doc.layers[0].name = name; doc.layers[0].ctx.drawImage(canvas, 0, 0); refreshAll(); return; }
  pushHistory('Coller');
  if (x == null) { x = Math.round((doc.w - canvas.width) / 2); y = Math.round((doc.h - canvas.height) / 2); }
  const l = createLayer(name, doc.w, doc.h); l.ctx.drawImage(canvas, x, y); insertLayer(l);
  doc.sel = { shape: 'rect', x, y, w: canvas.width, h: canvas.height };
  setTool('move'); refreshAll();
}
async function pasteFromMenu() {
  if (clipboard && clipboard.fresh) { pasteCanvas(clipboard.canvas, clipboard.x, clipboard.y); return; }
  try {
    const items = await navigator.clipboard.read();
    for (const it of items) {
      const type = it.types.find(t => t.startsWith('image/'));
      if (type) { const blob = await it.getType(type); const img = await loadImage(URL.createObjectURL(blob)); const c = makeCanvas(img.width, img.height); c.getContext('2d').drawImage(img, 0, 0); pasteCanvas(c); return; }
    }
  } catch (e) { /* ignore */ }
  if (clipboard) pasteCanvas(clipboard.canvas, clipboard.x, clipboard.y);
  else toast('Rien à coller');
}
document.addEventListener('paste', async e => {
  if (e.target.matches && e.target.matches('input, textarea')) return;
  e.preventDefault();
  if (clipboard && clipboard.fresh) { pasteCanvas(clipboard.canvas, clipboard.x, clipboard.y); return; }
  const item = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
  if (item) {
    const img = await loadImage(URL.createObjectURL(item.getAsFile()));
    const c = makeCanvas(img.width, img.height); c.getContext('2d').drawImage(img, 0, 0); pasteCanvas(c);
  } else if (clipboard) pasteCanvas(clipboard.canvas, clipboard.x, clipboard.y);
});
window.addEventListener('blur', () => { if (clipboard) clipboard.fresh = false; });
function layerViaCopy() {
  if (!doc) return;
  if (!doc.sel) { layerDuplicate(); return; }
  const tmp = makeCanvas(doc.w, doc.h), c = tmp.getContext('2d');
  c.save(); clipSel(c); c.drawImage(L().canvas, 0, 0); c.restore();
  pushHistory('Calque par copier');
  const l = createLayer('Calque ' + (doc.layers.length + 1), doc.w, doc.h); l.ctx.drawImage(tmp, 0, 0); insertLayer(l); refreshAll();
  rec('layerViaCopy');
}

/* ======================================================================
 * Image : taille, rotation, recadrage
 * ==================================================================== */
function transformAll(label, nw, nh, fn) {
  pushHistory(label);
  doc.layers.forEach(l => {
    const old = l.canvas; const c = makeCanvas(nw, nh), x = c.getContext('2d');
    x.imageSmoothingQuality = 'high';
    fn(x, old);
    l.canvas = c; l.ctx = x;
  });
  doc.w = nw; doc.h = nh; doc.sel = null;
  resizeComp(); fitView(); refreshAll();
}
// p = { mode: 'pct', ratio } ou { mode: 'abs', w, h } ou { mode: 'fit', maxW, maxH, enlarge }, + smooth
function doResize(p) {
  let w = p.w, h = p.h;
  if (p.mode === 'pct') { w = doc.w * p.ratio; h = doc.h * p.ratio; }
  else if (p.mode === 'fit') {
    let k = Math.min(p.maxW / doc.w, p.maxH / doc.h);
    if (!p.enlarge) k = Math.min(k, 1);
    w = doc.w * k; h = doc.h * k;
  }
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  if (w !== doc.w || h !== doc.h) transformAll('Taille de l\'image', w, h, (x, old) => { x.imageSmoothingEnabled = p.smooth !== 'none'; x.drawImage(old, 0, 0, w, h); });
  rec('resize', p);
}
async function resizeImage() {
  if (!doc) return;
  const ratio = doc.w / doc.h;
  const v = await showDialog({
    title: 'Taille de l\'image',
    fields: [
      { id: 'w', label: 'Largeur (px)', type: 'number', value: doc.w, min: 1, max: 20000 },
      { id: 'h', label: 'Hauteur (px)', type: 'number', value: doc.h, min: 1, max: 20000 },
      { id: 'pct', label: 'Pourcentage', type: 'number', value: 100, min: 1, max: 1000 },
      { id: 'keep', label: 'Conserver les proportions', type: 'checkbox', value: true },
      { id: 'smooth', label: 'Rééchantillonnage', type: 'select', value: 'high', options: [['high', 'Lisse (photos)'], ['none', 'Plus proche voisin (pixel art)']] }
    ],
    onChange(vals, set, changed) {
      if (changed === 'pct') { set('w', Math.max(1, Math.round(doc.w * vals.pct / 100))); set('h', Math.max(1, Math.round(doc.h * vals.pct / 100))); }
      else if (vals.keep && changed === 'w') set('h', Math.max(1, Math.round(vals.w / ratio)));
      else if (vals.keep && changed === 'h') set('w', Math.max(1, Math.round(vals.h * ratio)));
    }
  });
  if (!v) return;
  // proportions conservées → enregistré en pourcentage (s'adapte à chaque image dans une action)
  doResize(v.keep ? { mode: 'pct', ratio: v.w / doc.w, smooth: v.smooth } : { mode: 'abs', w: v.w, h: v.h, smooth: v.smooth });
}
async function fitImage() {
  if (!doc) return;
  const v = await showDialog({
    title: 'Adapter la taille (garde les proportions)',
    message: 'L\'image est réduite pour tenir dans le cadre choisi. Idéal dans une action pour traiter un dossier de photos.',
    fields: [
      { id: 'maxW', label: 'Largeur max (px)', type: 'number', value: 1920, min: 1, max: 20000 },
      { id: 'maxH', label: 'Hauteur max (px)', type: 'number', value: 1080, min: 1, max: 20000 },
      { id: 'enlarge', label: 'Agrandir les petites images', type: 'checkbox', value: false },
      { id: 'smooth', label: 'Rééchantillonnage', type: 'select', value: 'high', options: [['high', 'Lisse (photos)'], ['none', 'Plus proche voisin (pixel art)']] }
    ]
  });
  if (v) doResize({ mode: 'fit', ...v });
}
function doCanvasSize(p) {
  const [ax, ay] = p.anchor.split(',').map(Number);
  const ox = Math.round((p.w - doc.w) * ax), oy = Math.round((p.h - doc.h) * ay);
  transformAll('Taille de la zone de travail', p.w, p.h, (x, old) => x.drawImage(old, ox, oy));
  rec('canvasSize', p);
}
async function canvasSize() {
  if (!doc) return;
  const anchors = [['0,0', 'Haut gauche'], ['.5,0', 'Haut'], ['1,0', 'Haut droite'], ['0,.5', 'Gauche'], ['.5,.5', 'Centre'], ['1,.5', 'Droite'], ['0,1', 'Bas gauche'], ['.5,1', 'Bas'], ['1,1', 'Bas droite']];
  const v = await showDialog({
    title: 'Taille de la zone de travail',
    fields: [
      { id: 'w', label: 'Largeur (px)', type: 'number', value: doc.w, min: 1, max: 20000 },
      { id: 'h', label: 'Hauteur (px)', type: 'number', value: doc.h, min: 1, max: 20000 },
      { id: 'anchor', label: 'Ancrage', type: 'select', value: '.5,.5', options: anchors }
    ]
  });
  if (v) doCanvasSize(v);
}
function rotateImage(deg) {
  if (!doc) return;
  const swap = deg % 180 !== 0, nw = swap ? doc.h : doc.w, nh = swap ? doc.w : doc.h;
  transformAll(`Rotation ${deg}°`, nw, nh, (x, old) => { x.translate(nw / 2, nh / 2); x.rotate(deg * Math.PI / 180); x.drawImage(old, -old.width / 2, -old.height / 2); });
  rec('rotate', { deg });
}
function flipImage(horizontal) {
  if (!doc) return;
  transformAll(horizontal ? 'Symétrie horizontale' : 'Symétrie verticale', doc.w, doc.h, (x, old) => {
    if (horizontal) { x.translate(doc.w, 0); x.scale(-1, 1); } else { x.translate(0, doc.h); x.scale(1, -1); }
    x.drawImage(old, 0, 0);
  });
  rec('flip', { h: horizontal });
}
function cropToSelection() {
  if (!doc) return;
  if (!doc.sel) { toast('Fais d\'abord une sélection à recadrer.'); return; }
  const b = selBounds(); if (b.w < 1 || b.h < 1) return;
  transformAll('Recadrer', b.w, b.h, (x, old) => x.drawImage(old, -b.x, -b.y));
  rec('crop');
}
function trimTransparent() {
  if (!doc) return;
  compose();
  const d = compCtx.getImageData(0, 0, doc.w, doc.h).data;
  let x0 = doc.w, y0 = doc.h, x1 = -1, y1 = -1;
  for (let y = 0; y < doc.h; y++) for (let x = 0; x < doc.w; x++) if (d[(y * doc.w + x) * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) { toast('L\'image est entièrement transparente.'); return; }
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  transformAll('Rogner la transparence', w, h, (x, old) => x.drawImage(old, -x0, -y0));
  rec('trim');
}

/* ======================================================================
 * Réglages et filtres
 * ==================================================================== */
function applyToLayer(layer, filtered) {
  const c = layer.ctx, orig = applyToLayer.orig;
  c.save(); c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1;
  c.clearRect(0, 0, doc.w, doc.h);
  if (doc.sel) { c.drawImage(orig, 0, 0); clipSel(c); c.clearRect(0, 0, doc.w, doc.h); }
  c.drawImage(filtered, 0, 0);
  c.restore();
}
// dv = valeurs directes (lecture d'une action) : pas de dialogue
async function runFilter(key, dv, label, fields, fn) {
  if (!doc) return;
  if (!requireEditable()) return;
  const layer = L(), orig = cloneCanvas(layer.canvas);
  const compute = v => { const out = makeCanvas(doc.w, doc.h); fn(orig, out, v || {}); return out; };
  const apply = v => { applyToLayer.orig = orig; applyToLayer(layer, compute(v)); requestRender(); };
  if (dv || !fields || !fields.length) { pushHistory(label); apply(dv || {}); refreshLayersThumbs(); rec('filter', { id: key, label, v: dv || {} }); return; }
  let pending = null, scheduled = false;
  const v = await showDialog({
    title: label, fields, preview: true,
    onChange(vals) {
      pending = vals;
      if (!scheduled) { scheduled = true; requestAnimationFrame(() => { scheduled = false; if (pending) apply(pending); }); }
    }
  });
  pending = null;
  // restaurer l'original, puis appliquer de façon annulable
  const c = layer.ctx; c.clearRect(0, 0, doc.w, doc.h); c.drawImage(orig, 0, 0);
  if (v) { pushHistory(label); apply(v); rec('filter', { id: key, label, v }); }
  requestRender(); refreshLayersThumbs();
}
const cssF = f => (src, out) => { const c = out.getContext('2d'); c.filter = f; c.drawImage(src, 0, 0); c.filter = 'none'; };
function pixelOp(src, out, fn) {
  const c = out.getContext('2d', { willReadFrequently: true }); c.drawImage(src, 0, 0);
  const id = c.getImageData(0, 0, out.width, out.height); fn(id.data, out.width, out.height); c.putImageData(id, 0, 0);
}
function convolve(src, out, k, gray = false, bias = 0) {
  const w = out.width, h = out.height;
  const c = out.getContext('2d', { willReadFrequently: true }); c.drawImage(src, 0, 0);
  const id = c.getImageData(0, 0, w, h), s = id.data, o = new Uint8ClampedArray(s.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0, n = 0;
    for (let ky = -1; ky <= 1; ky++) {
      const yy = clamp(y + ky, 0, h - 1);
      for (let kx = -1; kx <= 1; kx++) {
        const xx = clamp(x + kx, 0, w - 1), i = (yy * w + xx) * 4, kv = k[n++];
        r += s[i] * kv; g += s[i + 1] * kv; b += s[i + 2] * kv;
      }
    }
    const i = (y * w + x) * 4;
    if (gray) { const v = (r * .3 + g * .59 + b * .11) + bias; o[i] = o[i + 1] = o[i + 2] = v; }
    else { o[i] = r + bias; o[i + 1] = g + bias; o[i + 2] = b + bias; }
    o[i + 3] = s[i + 3];
  }
  id.data.set(o); c.putImageData(id, 0, 0);
}
const range = (id, label, min, max, value, step = 1) => ({ id, label, type: 'range', min, max, value, step });

const FILTERS = {
  brightness: dv => runFilter('brightness', dv, 'Luminosité / Contraste', [range('b', 'Luminosité', -100, 100, 0), range('c', 'Contraste', -100, 100, 0)],
    (s, o, v) => cssF(`brightness(${1 + v.b / 100}) contrast(${1 + v.c / 100})`)(s, o)),
  hueSat: dv => runFilter('hueSat', dv, 'Teinte / Saturation', [range('h', 'Teinte', -180, 180, 0), range('s', 'Saturation', -100, 100, 0), range('l', 'Luminosité', -100, 100, 0)],
    (s, o, v) => cssF(`hue-rotate(${v.h}deg) saturate(${1 + v.s / 100}) brightness(${1 + v.l / 100})`)(s, o)),
  colorBalance: dv => runFilter('colorBalance', dv, 'Balance des couleurs', [range('r', 'Cyan ↔ Rouge', -100, 100, 0), range('g', 'Magenta ↔ Vert', -100, 100, 0), range('b', 'Jaune ↔ Bleu', -100, 100, 0)],
    (s, o, v) => pixelOp(s, o, d => { for (let i = 0; i < d.length; i += 4) { d[i] += v.r; d[i + 1] += v.g; d[i + 2] += v.b; } })),
  levels: dv => runFilter('levels', dv, 'Niveaux', [range('lo', 'Noir (entrée)', 0, 254, 0), range('hi', 'Blanc (entrée)', 1, 255, 255), range('gamma', 'Gamma', 0.1, 3, 1, 0.05)],
    (s, o, v) => {
      const lo = Math.min(v.lo, v.hi - 1), hi = Math.max(v.hi, lo + 1), lut = new Uint8ClampedArray(256);
      for (let i = 0; i < 256; i++) lut[i] = 255 * Math.pow(clamp((i - lo) / (hi - lo), 0, 1), 1 / v.gamma);
      pixelOp(s, o, d => { for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; } });
    }),
  vibrance: dv => runFilter('vibrance', dv, 'Température', [range('t', 'Froid ↔ Chaud', -100, 100, 0), range('tint', 'Vert ↔ Magenta', -100, 100, 0)],
    (s, o, v) => pixelOp(s, o, d => { for (let i = 0; i < d.length; i += 4) { d[i] += v.t * .6; d[i + 2] -= v.t * .6; d[i + 1] -= v.tint * .5; } })),
  grayscale: dv => runFilter('grayscale', dv, 'Noir et blanc', null, cssF('grayscale(1)')),
  sepia: dv => runFilter('sepia', dv, 'Sépia', null, cssF('sepia(1)')),
  invert: dv => runFilter('invert', dv, 'Négatif', null, (s, o) => pixelOp(s, o, d => { for (let i = 0; i < d.length; i += 4) { d[i] = 255 - d[i]; d[i + 1] = 255 - d[i + 1]; d[i + 2] = 255 - d[i + 2]; } })),
  threshold: dv => runFilter('threshold', dv, 'Seuil', [range('t', 'Seuil', 0, 255, 128)],
    (s, o, v) => pixelOp(s, o, d => { for (let i = 0; i < d.length; i += 4) { const l = d[i] * .3 + d[i + 1] * .59 + d[i + 2] * .11, c = l >= v.t ? 255 : 0; d[i] = d[i + 1] = d[i + 2] = c; } })),
  posterize: dv => runFilter('posterize', dv, 'Postériser', [range('n', 'Niveaux', 2, 16, 4)],
    (s, o, v) => pixelOp(s, o, d => { const st = 255 / (v.n - 1); for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) d[i + k] = Math.round(d[i + k] / st) * st; })),
  blur: dv => runFilter('blur', dv, 'Flou gaussien', [range('r', 'Rayon (px)', 0, 60, 4, .5)], (s, o, v) => cssF(`blur(${v.r}px)`)(s, o)),
  motionBlur: dv => runFilter('motionBlur', dv, 'Flou directionnel', [range('a', 'Angle (°)', 0, 180, 0), range('d', 'Distance (px)', 1, 100, 15)],
    (s, o, v) => {
      const c = o.getContext('2d'), n = Math.max(2, Math.min(40, Math.round(v.d))), rad = v.a * Math.PI / 180;
      for (let i = 0; i < n; i++) { const t = (i / (n - 1) - .5) * v.d; c.globalAlpha = 1 / (i + 1); c.drawImage(s, Math.cos(rad) * t, Math.sin(rad) * t); }
      c.globalAlpha = 1;
    }),
  sharpen: dv => runFilter('sharpen', dv, 'Netteté', [range('a', 'Intensité', 0, 3, 1, .1)],
    (s, o, v) => convolve(s, o, [0, -v.a, 0, -v.a, 1 + 4 * v.a, -v.a, 0, -v.a, 0])),
  edges: dv => runFilter('edges', dv, 'Détection des contours', null, (s, o) => convolve(s, o, [-1, -1, -1, -1, 8, -1, -1, -1, -1], true)),
  emboss: dv => runFilter('emboss', dv, 'Estampage', null, (s, o) => convolve(s, o, [-2, -1, 0, -1, 1, 1, 0, 1, 2], true, 64)),
  noise: dv => runFilter('noise', dv, 'Ajout de bruit', [range('a', 'Quantité', 0, 100, 20), { id: 'mono', label: 'Monochrome', type: 'checkbox', value: true }],
    (s, o, v) => pixelOp(s, o, d => {
      let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - .5) * 2.55 * v.a;
      for (let i = 0; i < d.length; i += 4) { if (v.mono) { const n = rnd(); d[i] += n; d[i + 1] += n; d[i + 2] += n; } else { d[i] += rnd(); d[i + 1] += rnd(); d[i + 2] += rnd(); } }
    })),
  pixelate: dv => runFilter('pixelate', dv, 'Pixelisation', [range('s', 'Taille des blocs', 2, 100, 10)],
    (s, o, v) => {
      const sw = Math.max(1, Math.round(s.width / v.s)), sh = Math.max(1, Math.round(s.height / v.s)), t = makeCanvas(sw, sh), tc = t.getContext('2d');
      tc.drawImage(s, 0, 0, sw, sh);
      const c = o.getContext('2d'); c.imageSmoothingEnabled = false; c.drawImage(t, 0, 0, s.width, s.height);
    }),
  vignette: dv => runFilter('vignette', dv, 'Vignettage', [range('a', 'Intensité', 0, 100, 50), range('r', 'Taille', 10, 100, 60)],
    (s, o, v) => {
      const c = o.getContext('2d'); c.drawImage(s, 0, 0);
      const w = o.width, h = o.height, R = Math.hypot(w, h) / 2;
      const g = c.createRadialGradient(w / 2, h / 2, R * v.r / 100 * .6, w / 2, h / 2, R);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${v.a / 100})`);
      c.globalCompositeOperation = 'source-atop'; c.fillStyle = g; c.fillRect(0, 0, w, h);
    }),
  dropShadow: dv => runFilter('dropShadow', dv, 'Ombre portée (calque)', [range('x', 'Décalage X', -100, 100, 8), range('y', 'Décalage Y', -100, 100, 8), range('b', 'Flou', 0, 60, 10), range('a', 'Opacité', 0, 100, 60), { id: 'c', label: 'Couleur', type: 'color', value: '#000000' }],
    (s, o, v) => { const c = o.getContext('2d'); c.shadowColor = rgba(v.c, v.a / 100); c.shadowBlur = v.b; c.shadowOffsetX = v.x; c.shadowOffsetY = v.y; c.drawImage(s, 0, 0); }),
  outline: dv => runFilter('outline', dv, 'Contour extérieur (calque)', [range('w', 'Épaisseur', 1, 40, 4), { id: 'c', label: 'Couleur', type: 'color', value: '#ffffff' }],
    (s, o, v) => {
      const c = o.getContext('2d'), t = makeCanvas(s.width, s.height), tc = t.getContext('2d');
      const steps = Math.max(8, Math.round(v.w * 4));
      for (let i = 0; i < steps; i++) { const a = i / steps * Math.PI * 2; tc.drawImage(s, Math.cos(a) * v.w, Math.sin(a) * v.w); }
      tc.globalCompositeOperation = 'source-in'; tc.fillStyle = v.c; tc.fillRect(0, 0, t.width, t.height);
      c.drawImage(t, 0, 0); c.drawImage(s, 0, 0);
    })
};

/* ======================================================================
 * Fichiers
 * ==================================================================== */
const IMG_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'ico'];
function pickFilesBrowser() {
  return new Promise(res => {
    const inp = $('#file-input');
    inp.value = '';
    inp.onchange = async () => {
      const out = [];
      for (const f of inp.files) {
        const b64 = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result.split(',')[1]); fr.readAsDataURL(f); });
        out.push({ name: f.name, ext: f.name.split('.').pop().toLowerCase(), base64: b64, path: null });
      }
      res(out);
    };
    inp.click();
  });
}
async function pickFiles() {
  if (api) return api.openFile({ title: 'Ouvrir', filters: [{ name: 'Images et projets', extensions: [...IMG_EXT, 'pforge'] }, { name: 'Projet PhotoDraw', extensions: ['pforge'] }, { name: 'Tous les fichiers', extensions: ['*'] }] });
  return pickFilesBrowser();
}
async function openFiles(asLayer = false) {
  const files = await pickFiles();
  for (const f of files) await openFileResult(f, asLayer);
}
async function openFileResult(f, asLayer = false) {
  try {
    if (f.ext === 'pfaction') { if (window.importActionData) window.importActionData(JSON.parse(b64ToText(f.base64))); return; }
    if (f.ext === 'pforge' || f.base64.startsWith('eyJ')) { await loadProject(JSON.parse(b64ToText(f.base64)), f); return; }
    const img = await loadImage(`data:${MIME[f.ext] || 'image/png'};base64,${f.base64}`);
    const w = img.naturalWidth || img.width || 512, h = img.naturalHeight || img.height || 512;
    if (asLayer && doc) {
      pushHistory('Importer comme calque');
      const l = createLayer(f.name.replace(/\.[^.]+$/, ''), doc.w, doc.h);
      l.ctx.drawImage(img, Math.round((doc.w - w) / 2), Math.round((doc.h - h) / 2), w, h);
      insertLayer(l); refreshAll();
    } else {
      const d = makeDoc(w, h, f.name.replace(/\.[^.]+$/, ''));
      const l = createLayer('Arrière-plan', w, h); l.ctx.drawImage(img, 0, 0, w, h);
      d.layers.push(l); d.exportPath = f.path; addDocument(d);
    }
  } catch (e) {
    console.error(e); showChoice('Erreur', `Impossible d'ouvrir « ${f.name} ».`, [{ id: 'ok', label: 'OK', primary: true }]);
  }
}
async function loadProject(data, f) {
  if (!data || !['PhotoDraw', 'PhotoDraw', 'PhotoDraw', 'PixelForge'].includes(data.app)) throw new Error('Fichier de projet invalide');
  const d = makeDoc(data.w, data.h, data.name || f.name.replace(/\.pforge$/i, ''));
  for (const ld of data.layers) {
    const l = createLayer(ld.name, data.w, data.h);
    Object.assign(l, { visible: ld.visible !== false, opacity: ld.opacity ?? 1, blend: ld.blend || 'source-over' });
    if (ld.data) l.ctx.drawImage(await loadImage(ld.data), 0, 0);
    d.layers.push(l);
  }
  d.active = clamp(data.active ?? d.layers.length - 1, 0, d.layers.length - 1);
  d.path = f.path || null;
  addDocument(d);
}
function projectJSON() {
  return JSON.stringify({
    app: 'PhotoDraw', version: 1, name: doc.name, w: doc.w, h: doc.h, active: doc.active,
    layers: doc.layers.map(l => ({ name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, data: l.canvas.toDataURL('image/png') }))
  });
}
async function saveProject(saveAs = false) {
  if (!doc) return false;
  const json = projectJSON();
  if (api) {
    const p = await api.saveFile({ title: 'Enregistrer le projet', path: saveAs ? null : doc.path, defaultPath: doc.name + '.pforge', filters: [{ name: 'Projet PhotoDraw', extensions: ['pforge'] }], data: json, encoding: 'utf8' });
    if (!p) return false;
    doc.path = p; doc.name = p.split(/[\\/]/).pop().replace(/\.pforge$/i, '');
  } else downloadBlob(new Blob([json], { type: 'application/json' }), doc.name + '.pforge');
  doc.dirty = false; renderTabs(); updateTitle(); toast('Projet enregistré');
  return true;
}
function downloadBlob(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
async function exportImage(fmtDefault = 'png') {
  if (!doc) return;
  const v = await showDialog({
    title: 'Exporter l\'image',
    fields: [
      { id: 'fmt', label: 'Format', type: 'select', value: fmtDefault, options: [['png', 'PNG (transparence)'], ['jpg', 'JPEG'], ['webp', 'WebP']] },
      range('q', 'Qualité (JPEG/WebP)', 1, 100, 92),
      { id: 'scale', label: 'Échelle (%)', type: 'number', value: 100, min: 1, max: 800 },
      { id: 'sel', label: 'Seulement la sélection', type: 'checkbox', value: false }
    ]
  });
  if (!v) return;
  compose();
  const b = v.sel && doc.sel ? selBounds() : { x: 0, y: 0, w: doc.w, h: doc.h };
  const ow = Math.max(1, Math.round(b.w * v.scale / 100)), oh = Math.max(1, Math.round(b.h * v.scale / 100));
  const out = makeCanvas(ow, oh), c = out.getContext('2d');
  c.imageSmoothingQuality = 'high';
  if (v.fmt === 'jpg') { c.fillStyle = '#ffffff'; c.fillRect(0, 0, ow, oh); }
  c.drawImage(comp, b.x, b.y, b.w, b.h, 0, 0, ow, oh);
  const mime = v.fmt === 'jpg' ? 'image/jpeg' : 'image/' + v.fmt;
  const url = out.toDataURL(mime, v.q / 100);
  if (api) {
    const p = await api.saveFile({ title: 'Exporter', defaultPath: doc.name + '.' + v.fmt, filters: [{ name: v.fmt.toUpperCase(), extensions: [v.fmt === 'jpg' ? 'jpg' : v.fmt] }], data: url.split(',')[1] });
    if (p) { toast('Exporté : ' + p.split(/[\\/]/).pop()); if (window.ednid) window.ednid.stat('photodraw_exports', 1); }
  } else out.toBlob(blob => downloadBlob(blob, doc.name + '.' + v.fmt), mime, v.q / 100);
}

/* Glisser-déposer */
let dragCounter = 0;
window.addEventListener('dragenter', e => { e.preventDefault(); if (!e.dataTransfer.types.includes('Files')) return; dragCounter++; document.body.classList.add('dragging'); });
window.addEventListener('dragleave', e => { e.preventDefault(); if (!e.dataTransfer.types.includes('Files')) return; if (--dragCounter <= 0) { dragCounter = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', async e => {
  e.preventDefault(); dragCounter = 0; document.body.classList.remove('dragging');
  if (e.dataTransfer.types.includes('application/x-pf-layer')) return;
  for (const f of e.dataTransfer.files) {
    const b64 = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result.split(',')[1]); fr.readAsDataURL(f); });
    const ext = f.name.split('.').pop().toLowerCase();
    await openFileResult({ name: f.name, ext, base64: b64, path: null }, !!doc && ext !== 'pforge' && e.shiftKey);
  }
});

/* ======================================================================
 * Dialogues
 * ==================================================================== */
let modalOpen = false;
function showDialog({ title, fields = [], okLabel = 'OK', onChange, message }) {
  return new Promise(resolve => {
    const m = $('#modal');
    let html = `<div class="mh">${title}</div><div class="mb">${message ? `<p>${message}</p>` : ''}`;
    fields.forEach(f => {
      const id = 'f_' + f.id;
      let ctl;
      switch (f.type) {
        case 'range': ctl = `<input type="range" id="${id}" min="${f.min}" max="${f.max}" step="${f.step || 1}" value="${f.value}"><input type="number" class="rv" data-for="${id}" min="${f.min}" max="${f.max}" step="${f.step || 1}" value="${f.value}">`; break;
        case 'number': ctl = `<input type="number" id="${id}" min="${f.min ?? ''}" max="${f.max ?? ''}" value="${f.value}">`; break;
        case 'checkbox': ctl = `<input type="checkbox" id="${id}" ${f.value ? 'checked' : ''}>`; break;
        case 'select': ctl = `<select id="${id}">${f.options.map(([v, l]) => `<option value="${v}" ${String(v) === String(f.value) ? 'selected' : ''}>${l}</option>`).join('')}</select>`; break;
        case 'textarea': ctl = `<textarea id="${id}"></textarea>`; break;
        case 'color': ctl = `<input type="color" id="${id}" value="${f.value}">`; break;
        default: ctl = `<input type="text" id="${id}">`;
      }
      html += `<div class="field"><label for="${id}">${f.label}</label><div class="ctl">${ctl}</div></div>`;
    });
    html += `</div><div class="mf"><button data-r="cancel">Annuler</button><button class="primary" data-r="ok">${okLabel}</button></div>`;
    m.innerHTML = html;
    fields.forEach(f => { if (f.type === 'text' || f.type === 'textarea') m.querySelector('#f_' + f.id).value = f.value ?? ''; });
    const read = () => {
      const o = {};
      fields.forEach(f => {
        const el = m.querySelector('#f_' + f.id);
        o[f.id] = f.type === 'checkbox' ? el.checked : (f.type === 'range' || f.type === 'number') ? (parseFloat(el.value) || 0) : el.value;
        if (f.type === 'number' && f.min != null) o[f.id] = clamp(o[f.id], f.min, f.max ?? Infinity);
      });
      return o;
    };
    const set = (id, val) => { const el = m.querySelector('#f_' + id); el.value = val; const rv = m.querySelector(`[data-for="f_${id}"]`); if (rv) rv.value = val; };
    m.querySelectorAll('input, select, textarea').forEach(el => {
      el.addEventListener('input', () => {
        if (el.dataset.for) m.querySelector('#' + el.dataset.for).value = el.value;
        else { const rv = m.querySelector(`[data-for="${el.id}"]`); if (rv) rv.value = el.value; }
        const fid = (el.dataset.for || el.id).slice(2);
        if (onChange) onChange(read(), set, fid);
      });
      if (el.tagName === 'SELECT' || el.type === 'checkbox') el.addEventListener('change', () => onChange && onChange(read(), set, el.id.slice(2)));
    });
    const close = r => { $('#modal-bg').classList.remove('show'); modalOpen = false; document.removeEventListener('keydown', key, true); resolve(r); };
    const key = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); }
      else if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON') { e.preventDefault(); e.stopPropagation(); close(read()); }
      else if (e.key === 'Enter' && e.target.tagName === 'TEXTAREA' && e.ctrlKey) { e.preventDefault(); close(read()); }
      e.stopPropagation();
    };
    document.addEventListener('keydown', key, true);
    m.querySelector('[data-r=cancel]').onclick = () => close(null);
    m.querySelector('[data-r=ok]').onclick = () => close(read());
    $('#modal-bg').classList.add('show'); modalOpen = true;
    const first = m.querySelector('textarea, input[type=text], input[type=number], select, input');
    if (first) setTimeout(() => { first.focus(); if (first.select) first.select(); }, 20);
    else m.querySelector('[data-r=ok]').focus();
    if (onChange) onChange(read(), set, null);
  });
}
function showChoice(title, message, buttons) {
  return new Promise(resolve => {
    const m = $('#modal');
    m.innerHTML = `<div class="mh">${title}</div><div class="mb"><p>${message}</p></div><div class="mf">${buttons.map(b => `<button data-id="${b.id}" class="${b.primary ? 'primary' : ''}">${b.label}</button>`).join('')}</div>`;
    const close = r => { $('#modal-bg').classList.remove('show'); modalOpen = false; document.removeEventListener('keydown', key, true); resolve(r); };
    const key = e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); close(null); } };
    document.addEventListener('keydown', key, true);
    m.querySelectorAll('button').forEach(b => b.onclick = () => close(b.dataset.id));
    $('#modal-bg').classList.add('show'); modalOpen = true;
    const p = m.querySelector('.primary'); if (p) p.focus();
  });
}

const PRESETS = [
  ['Personnalisé', 0, 0], ['HD 720p', 1280, 720], ['Full HD 1080p', 1920, 1080], ['4K UHD', 3840, 2160],
  ['A4 300 dpi', 2480, 3508], ['Carré Instagram', 1080, 1080], ['Story / mobile', 1080, 1920], ['Miniature YouTube', 1280, 720],
  ['Icône 512', 512, 512], ['Sprite 64', 64, 64], ['Sprite 32', 32, 32], ['Bannière web', 1500, 500]
];
async function newDialog() {
  const v = await showDialog({
    title: 'Nouveau projet', okLabel: 'Créer',
    fields: [
      { id: 'name', label: 'Nom', type: 'text', value: 'Sans titre' },
      { id: 'preset', label: 'Modèle', type: 'select', value: '2', options: PRESETS.map((p, i) => [String(i), p[1] ? `${p[0]} — ${p[1]}×${p[2]}` : p[0]]) },
      { id: 'w', label: 'Largeur (px)', type: 'number', value: 1920, min: 1, max: 20000 },
      { id: 'h', label: 'Hauteur (px)', type: 'number', value: 1080, min: 1, max: 20000 },
      { id: 'bg', label: 'Fond', type: 'select', value: 'white', options: [['white', 'Blanc'], ['black', 'Noir'], ['transparent', 'Transparent'], ['bgcolor', 'Couleur d\'arrière-plan']] }
    ],
    onChange(v, set, changed) {
      if (changed === 'preset') { const p = PRESETS[+v.preset]; if (p[1]) { set('w', p[1]); set('h', p[2]); } }
      else if (changed === 'w' || changed === 'h') set('preset', '0');
    }
  });
  if (!v) return;
  if (v.w * v.h > 100e6) { toast('Image trop grande (max ~100 mégapixels).'); return; }
  const fill = v.bg === 'white' ? '#ffffff' : v.bg === 'black' ? '#000000' : v.bg === 'bgcolor' ? bg : null;
  newDocument(v.w, v.h, fill, v.name || 'Sans titre');
}

/* ======================================================================
 * Menus
 * ==================================================================== */
const need = fn => () => { if (doc) fn(); else toast('Ouvre ou crée d\'abord un document.'); };
const MENUS = [
  { label: 'Fichier', items: [
    ['Nouveau…', 'Ctrl+N', newDialog],
    ['Ouvrir…', 'Ctrl+O', () => openFiles(false)],
    ['Ouvrir comme calque…', 'Ctrl+Maj+O', need(() => openFiles(true))],
    '-',
    ['Enregistrer le projet', 'Ctrl+S', need(() => saveProject(false))],
    ['Enregistrer le projet sous…', 'Ctrl+Maj+S', need(() => saveProject(true))],
    '-',
    ['Exporter en PNG…', 'Ctrl+Maj+E', need(() => exportImage('png'))],
    ['Exporter en JPEG…', '', need(() => exportImage('jpg'))],
    ['Exporter en WebP…', '', need(() => exportImage('webp'))],
    '-',
    ['Fermer le document', 'Ctrl+W', need(() => closeDoc(docs.indexOf(doc)))],
    ['Quitter', 'Alt+F4', () => requestAppClose()]
  ]},
  { label: 'Édition', items: [
    ['Annuler', 'Ctrl+Z', undo],
    ['Rétablir', 'Ctrl+Y', redo],
    '-',
    ['Couper', 'Ctrl+X', need(cutSelection)],
    ['Copier', 'Ctrl+C', need(() => copySelection(false))],
    ['Copier avec fusion', 'Ctrl+Maj+C', need(() => copySelection(true))],
    ['Coller', 'Ctrl+V', pasteFromMenu],
    '-',
    ['Remplir avec le 1er plan', 'Alt+Retour', need(() => fillSelection(fg))],
    ['Remplir avec l\'arrière-plan', 'Ctrl+Retour', need(() => fillSelection(bg))],
    ['Contour…', '', need(strokeSelection)],
    ['Effacer', 'Suppr', need(clearSelection)]
  ]},
  { label: 'Image', items: [
    '#Réglages',
    ['Luminosité / Contraste…', '', need(FILTERS.brightness)],
    ['Niveaux…', 'Ctrl+L', need(FILTERS.levels)],
    ['Teinte / Saturation…', 'Ctrl+U', need(FILTERS.hueSat)],
    ['Balance des couleurs…', 'Ctrl+B', need(FILTERS.colorBalance)],
    ['Température…', '', need(FILTERS.vibrance)],
    ['Noir et blanc', 'Ctrl+Maj+U', need(FILTERS.grayscale)],
    ['Sépia', '', need(FILTERS.sepia)],
    ['Négatif', 'Ctrl+I', need(FILTERS.invert)],
    ['Seuil…', '', need(FILTERS.threshold)],
    ['Postériser…', '', need(FILTERS.posterize)],
    '-',
    ['Taille de l\'image…', 'Ctrl+Alt+I', need(resizeImage)],
    ['Adapter la taille…', '', need(fitImage)],
    ['Taille de la zone de travail…', 'Ctrl+Alt+C', need(canvasSize)],
    ['Rotation 90° horaire', '', need(() => rotateImage(90))],
    ['Rotation 90° antihoraire', '', need(() => rotateImage(-90))],
    ['Rotation 180°', '', need(() => rotateImage(180))],
    ['Symétrie horizontale', '', need(() => flipImage(true))],
    ['Symétrie verticale', '', need(() => flipImage(false))],
    '-',
    ['Recadrer selon la sélection', '', need(cropToSelection)],
    ['Rogner la transparence', '', need(trimTransparent)]
  ]},
  { label: 'Calque', items: [
    ['Nouveau calque', 'Ctrl+Maj+N', need(layerNew)],
    ['Dupliquer le calque', 'Ctrl+J', need(layerDuplicate)],
    ['Calque par copier (sélection)', '', need(layerViaCopy)],
    ['Supprimer le calque', '', need(layerDelete)],
    ['Propriétés du calque…', '', need(layerProps)],
    '-',
    ['Monter', 'Ctrl+]', need(() => layerMove(1))],
    ['Descendre', 'Ctrl+[', need(() => layerMove(-1))],
    ['Symétrie horizontale du calque', '', need(() => layerFlip(true))],
    ['Symétrie verticale du calque', '', need(() => layerFlip(false))],
    '-',
    ['Fusionner vers le bas', 'Ctrl+E', need(layerMerge)],
    ['Fusionner les calques visibles', '', need(mergeVisible)],
    ['Aplatir l\'image', '', need(flatten)],
    '-',
    ['Ombre portée…', '', need(FILTERS.dropShadow)],
    ['Contour extérieur…', '', need(FILTERS.outline)]
  ]},
  { label: 'Sélection', items: [
    ['Tout sélectionner', 'Ctrl+A', need(selectAll)],
    ['Désélectionner', 'Ctrl+D', need(deselect)],
    '-',
    ['Recadrer', '', need(cropToSelection)]
  ]},
  { label: 'Filtre', items: [
    '#Flou',
    ['Flou gaussien…', '', need(FILTERS.blur)],
    ['Flou directionnel…', '', need(FILTERS.motionBlur)],
    '#Netteté',
    ['Netteté…', '', need(FILTERS.sharpen)],
    '#Stylisation',
    ['Détection des contours', '', need(FILTERS.edges)],
    ['Estampage', '', need(FILTERS.emboss)],
    ['Pixelisation…', '', need(FILTERS.pixelate)],
    ['Vignettage…', '', need(FILTERS.vignette)],
    ['Ajout de bruit…', '', need(FILTERS.noise)]
  ]},
  { label: 'Affichage', items: [
    ['Zoom avant', 'Ctrl++', need(() => zoomCenter(1.25))],
    ['Zoom arrière', 'Ctrl+-', need(() => zoomCenter(1 / 1.25))],
    ['Ajuster à l\'écran', 'Ctrl+0', need(fitView)],
    ['Taille réelle (100 %)', 'Ctrl+1', need(zoom100)],
    '-',
    ['Plein écran', 'F11', () => { if (!api) document.documentElement.requestFullscreen?.(); }],
    ['Outils de développement', 'F12', () => {}]
  ]},
  { label: 'Aide', items: [
    ['Raccourcis clavier', 'F1', showShortcuts],
    ['À propos de PhotoDraw', '', () => showChoice('À propos', 'PhotoDraw 1.0 — éditeur d\'images de bureau.<br>Calques, modes de fusion, pinceaux, sélections, filtres, onglets, projets .pforge.', [{ id: 'ok', label: 'OK', primary: true }])]
  ]}
];
function buildMenus() {
  const bar = $('#menubar');
  MENUS.forEach(m => {
    const el = document.createElement('div'); el.className = 'menu';
    el.innerHTML = `<div class="mlabel">${m.label}</div><div class="dropdown"></div>`;
    const dd = el.querySelector('.dropdown');
    m.items.forEach(it => {
      if (it === '-') { dd.insertAdjacentHTML('beforeend', '<div class="msep"></div>'); return; }
      if (typeof it === 'string' && it[0] === '#') { dd.insertAdjacentHTML('beforeend', `<div class="mgroup">${it.slice(1)}</div>`); return; }
      const [label, sc, fn] = it;
      const mi = document.createElement('div'); mi.className = 'mitem';
      mi.innerHTML = `<span>${label}</span><span class="sc">${sc}</span>`;
      mi.onclick = e => { e.stopPropagation(); closeMenus(); fn(); };
      dd.appendChild(mi);
    });
    el.querySelector('.mlabel').addEventListener('mousedown', e => {
      e.stopPropagation();
      const open = el.classList.contains('open');
      closeMenus(); if (!open) el.classList.add('open');
    });
    el.addEventListener('mouseenter', () => { if ($('.menu.open') && !el.classList.contains('open')) { closeMenus(); el.classList.add('open'); } });
    bar.appendChild(el);
  });
  document.addEventListener('mousedown', e => { if (!e.target.closest('.menu')) closeMenus(); });
}
function closeMenus() { $$('.menu.open').forEach(m => m.classList.remove('open')); }

function showShortcuts() {
  const rows = [
    ['V', 'Déplacement'], ['M', 'Sélection (rectangle / ellipse)'], ['B', 'Pinceau'], ['E', 'Gomme'], ['G', 'Pot de peinture / Dégradé'],
    ['I', 'Pipette'], ['T', 'Texte'], ['U', 'Formes'], ['H / Espace', 'Main'], ['Z', 'Zoom'],
    ['[ ]', 'Taille du pinceau'], ['X', 'Inverser les couleurs'], ['D', 'Couleurs par défaut'],
    ['Ctrl+Z / Ctrl+Y', 'Annuler / Rétablir'], ['Ctrl+A / Ctrl+D', 'Tout sélectionner / Désélectionner'],
    ['Ctrl+C / X / V', 'Copier / Couper / Coller'], ['Ctrl+J', 'Dupliquer le calque'], ['Ctrl+E', 'Fusionner vers le bas'],
    ['Ctrl+S', 'Enregistrer le projet'], ['Ctrl+Maj+E', 'Exporter'], ['Ctrl+0 / Ctrl+1', 'Ajuster / 100 %'],
    ['Molette', 'Zoom · Maj+molette = défilement'], ['Ctrl+Tab', 'Document suivant'], ['F9', 'Enregistrer / arrêter une action'], ['F10', 'Lire l\'action'], ['Ctrl+Alt+B', 'Traitement par lot']
  ];
  showChoice('Raccourcis clavier', `<table style="border-collapse:collapse;width:100%">${rows.map(r => `<tr><td style="padding:3px 14px 3px 0;color:#9ab;white-space:nowrap"><b>${r[0]}</b></td><td>${r[1]}</td></tr>`).join('')}</table>`, [{ id: 'ok', label: 'OK', primary: true }]);
}

/* ======================================================================
 * Raccourcis clavier
 * ==================================================================== */
const KEY_TOOLS = { v: ['move'], m: ['select'], b: ['brush'], e: ['eraser'], g: ['fill', 'gradient'], i: ['eyedropper'], t: ['text'], u: ['shape'], h: ['hand'], z: ['zoom'] };
document.addEventListener('keydown', e => {
  if (modalOpen) return;
  if (e.target.matches('input, textarea, select')) { if (e.key === 'Escape') e.target.blur(); return; }
  const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
  if (k === ' ' && !spaceDown) { spaceDown = true; updateCursor(); e.preventDefault(); return; }
  if (e.key === 'F1') { e.preventDefault(); showShortcuts(); return; }
  if (ctrl) {
    const map = {
      z: () => e.shiftKey ? redo() : undo(), y: redo,
      s: need(() => saveProject(e.shiftKey)), o: () => e.shiftKey ? need(() => openFiles(true))() : openFiles(false), n: () => e.shiftKey ? need(layerNew)() : newDialog(),
      a: need(selectAll), d: need(deselect), c: need(() => copySelection(e.shiftKey)), x: need(cutSelection), j: need(layerViaCopy),
      e: () => e.shiftKey ? need(() => exportImage('png'))() : need(layerMerge)(),
      i: need(FILTERS.invert), u: () => e.shiftKey ? need(FILTERS.grayscale)() : need(FILTERS.hueSat)(), l: need(FILTERS.levels), b: need(FILTERS.colorBalance),
      '0': need(fitView), '1': need(zoom100), '=': need(() => zoomCenter(1.25)), '+': need(() => zoomCenter(1.25)), '-': need(() => zoomCenter(.8)),
      ']': need(() => layerMove(1)), '[': need(() => layerMove(-1)), w: need(() => closeDoc(docs.indexOf(doc))),
      tab: () => { if (docs.length > 1) activateDoc((docs.indexOf(doc) + (e.shiftKey ? docs.length - 1 : 1)) % docs.length); },
      enter: need(() => fillSelection(bg))
    };
    if (e.altKey && k === 'i') { e.preventDefault(); need(resizeImage)(); return; }
    if (e.altKey && k === 'c') { e.preventDefault(); need(canvasSize)(); return; }
    if (k === 'v') return; // géré par l'évènement « paste »
    if (e.altKey && k === 'b') return; // traitement par lot (actions.js)
    if (map[k]) { e.preventDefault(); map[k](); }
    return;
  }
  if (e.altKey && k === 'enter') { e.preventDefault(); need(() => fillSelection(fg))(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); need(clearSelection)(); return; }
  if (e.key === 'Escape') { if (drag) return; closeMenus(); if (doc && doc.sel) deselect(); return; }
  if (k === 'x') { swapColors(); return; }
  if (k === 'd') { setFg('#000000'); setBg('#ffffff'); return; }
  if (k === '[' || k === ']') {
    const o = opts[currentTool]; if (!o || o.size == null) return;
    const step = o.size < 10 ? 1 : o.size < 50 ? 5 : 10;
    o.size = clamp(o.size + (k === ']' ? step : -step), 1, 500); syncOption('size'); requestRender(false); return;
  }
  if (KEY_TOOLS[k]) {
    const list = KEY_TOOLS[k], i = list.indexOf(currentTool);
    setTool(list[(i + 1) % list.length]);
    if (k === 'm' && i >= 0 && e.shiftKey) { opts.select.shape = opts.select.shape === 'rect' ? 'ellipse' : 'rect'; buildOptions(); }
  }
});
document.addEventListener('keyup', e => { if (e.key === ' ') { spaceDown = false; updateCursor(); } });

/* ======================================================================
 * Couleurs
 * ==================================================================== */
const PALETTE = ['#000000', '#3a3a3a', '#7a7a7a', '#b5b5b5', '#ffffff', '#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#00c7be', '#30b0ff', '#007aff',
  '#5856d6', '#af52de', '#ff2d55', '#a2845e', '#7f1d1d', '#9a3412', '#854d0e', '#166534', '#115e59', '#1e3a8a', '#4c1d95', '#831843'];
function setFg(c) { fg = c; updateColors(); }
function setBg(c) { bg = c; updateColors(); }
function swapColors() { [fg, bg] = [bg, fg]; updateColors(); }
function updateColors() {
  $('#sw-fg').style.background = fg; $('#sw-bg').style.background = bg;
  $('#mini-fg').style.background = fg; $('#mini-bg').style.background = bg;
  $('#hex').value = fg; $('#picker-fg').value = fg; $('#picker-bg').value = bg;
}
function buildColors() {
  $('#sw-fg').onclick = () => $('#picker-fg').click();
  $('#sw-bg').onclick = () => $('#picker-bg').click();
  $('#picker-fg').addEventListener('input', e => setFg(e.target.value));
  $('#picker-bg').addEventListener('input', e => setBg(e.target.value));
  $('#btn-swap').onclick = swapColors;
  $('#btn-reset').onclick = () => { setFg('#000000'); setBg('#ffffff'); };
  $('#hex').addEventListener('change', e => { let v = e.target.value.trim(); if (!v.startsWith('#')) v = '#' + v; if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) { const c = hexToRgb(v); setFg(rgbToHex(c.r, c.g, c.b)); } else updateColors(); });
  const p = $('#palette');
  PALETTE.forEach(c => {
    const d = document.createElement('div'); d.style.background = c; d.title = c + ' (clic droit = arrière-plan)';
    d.onclick = () => setFg(c); d.oncontextmenu = e => { e.preventDefault(); setBg(c); };
    p.appendChild(d);
  });
  updateColors();
}

/* ======================================================================
 * Panneaux : calques, historique, onglets, statut
 * ==================================================================== */
function renderLayers() {
  const list = $('#layers'); list.innerHTML = '';
  if (!doc) return;
  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const l = doc.layers[i];
    const row = document.createElement('div');
    row.className = 'layer' + (i === doc.active ? ' active' : '');
    row.draggable = true; row.dataset.i = i;
    row.innerHTML = `<button class="eye ${l.visible ? '' : 'off'}" title="Afficher/masquer"><svg viewBox="0 0 24 24">${ICONS.eye}</svg></button>
      <canvas width="44" height="32"></canvas><div class="lname"><div>${escapeHtml(l.name)}</div><div class="meta">${l.blend !== 'source-over' ? BLEND_MODES.find(b => b[0] === l.blend)[1] + ' · ' : ''}${Math.round(l.opacity * 100)} %</div></div>`;
    row.querySelector('.eye').onclick = e => { e.stopPropagation(); doLayerVisible({ fromTop: doc.layers.length - 1 - i, visible: !l.visible }); };
    row.onclick = () => { if (doc.active !== i) doLayerSelect({ index: i }); };
    row.ondblclick = () => layerRename(i);
    row.addEventListener('dragstart', e => { e.dataTransfer.setData('application/x-pf-layer', String(i)); e.dataTransfer.effectAllowed = 'move'; });
    row.addEventListener('dragover', e => {
      if (!e.dataTransfer.types.includes('application/x-pf-layer')) return;
      e.preventDefault(); e.stopPropagation();
      const r = row.getBoundingClientRect(), above = e.clientY < r.top + r.height / 2;
      row.classList.toggle('drop-above', above); row.classList.toggle('drop-below', !above);
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-above', 'drop-below'));
    row.addEventListener('drop', e => {
      if (!e.dataTransfer.types.includes('application/x-pf-layer')) return;
      e.preventDefault(); e.stopPropagation();
      const from = +e.dataTransfer.getData('application/x-pf-layer');
      const r = row.getBoundingClientRect(), above = e.clientY < r.top + r.height / 2;
      let to = above ? i + 1 : i; // au-dessus dans la liste = indice plus élevé
      if (from < to) to--;
      if (from === to) { refreshAll(); return; }
      pushHistory('Ordre des calques');
      const activeLayer = L();
      const [moved] = doc.layers.splice(from, 1); doc.layers.splice(to, 0, moved);
      doc.active = doc.layers.indexOf(activeLayer); refreshAll();
    });
    list.appendChild(row);
  }
  refreshLayersThumbs();
  const l = L();
  $('#l-blend').value = l.blend;
  $('#l-opacity').value = Math.round(l.opacity * 100);
  $('#l-opacity-v').textContent = Math.round(l.opacity * 100) + '%';
}
function escapeHtml(s) { return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }
function refreshLayersThumbs() {
  if (!doc) return;
  $$('#layers .layer').forEach(row => {
    const l = doc.layers[+row.dataset.i]; if (!l) return;
    const c = row.querySelector('canvas'), x = c.getContext('2d');
    x.clearRect(0, 0, c.width, c.height);
    const s = Math.min(c.width / doc.w, c.height / doc.h), w = doc.w * s, h = doc.h * s;
    x.drawImage(l.canvas, (c.width - w) / 2, (c.height - h) / 2, w, h);
  });
}
function buildLayerProps() {
  const sel = $('#l-blend');
  sel.innerHTML = BLEND_MODES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  sel.addEventListener('change', () => { if (!doc) return; doLayerProps({ blend: sel.value }); });
  const op = $('#l-opacity');
  op.addEventListener('pointerdown', () => { if (doc) pushHistory('Opacité du calque'); });
  op.addEventListener('input', () => { if (!doc) return; L().opacity = op.value / 100; $('#l-opacity-v').textContent = op.value + '%'; requestRender(); });
  op.addEventListener('change', () => { renderLayers(); rec('layerProps', { opacity: +op.value }); });
}
function renderHistory() {
  const h = $('#history'); h.innerHTML = '';
  if (!doc) return;
  const add = (label, cls, fn) => { const d = document.createElement('div'); d.className = 'hitem ' + cls; d.textContent = label; d.onclick = fn; h.appendChild(d); };
  const n = doc.undo.length;
  add('Ouverture', n === 0 ? 'current' : '', () => { while (doc.undo.length) undoQuiet(); refreshAll(); });
  doc.undo.forEach((s, i) => add(s.label, i === n - 1 ? 'current' : '', () => { while (doc.undo.length > i + 1) undoQuiet(); refreshAll(); }));
  [...doc.redo].reverse().forEach((s, j) => add(s.label, 'future', () => { for (let k = 0; k <= j; k++) redoQuiet(); refreshAll(); }));
  h.scrollTop = h.scrollHeight;
}
function undoQuiet() { const s = doc.undo.pop(); doc.redo.push(snapshot(s.label)); restoreSnapshot(s); markDirty(); }
function redoQuiet() { const s = doc.redo.pop(); doc.undo.push(snapshot(s.label)); restoreSnapshot(s); markDirty(); }
function renderTabs() {
  const t = $('#tabs'); t.innerHTML = '';
  docs.forEach((d, i) => {
    const el = document.createElement('div');
    el.className = 'tab' + (d === doc ? ' active' : '');
    el.innerHTML = `<span>${escapeHtml(d.name)}${d.dirty ? ' •' : ''}</span><span class="x" title="Fermer">✕</span>`;
    el.onclick = () => { if (d !== doc) activateDoc(i); };
    el.onauxclick = e => { if (e.button === 1) closeDoc(i); };
    el.querySelector('.x').onclick = e => { e.stopPropagation(); closeDoc(i); };
    t.appendChild(el);
  });
}
function updateStatus() {
  $('#st-doc').textContent = doc ? `${doc.w} × ${doc.h} px · ${doc.layers.length} calque${doc.layers.length > 1 ? 's' : ''}` : '—';
  $('#st-zoom').textContent = doc ? Math.round(zoom * 100) + ' %' : '—';
  $('#st-msg').textContent = doc && doc.sel ? `Sélection : ${Math.round(doc.sel.w)} × ${Math.round(doc.sel.h)}` : '';
}
function updateTitle() {
  const t = doc ? `${doc.name}${doc.dirty ? ' •' : ''} — PhotoDraw` : 'PhotoDraw';
  document.title = t; if (api) api.setTitle(t);
  ednidSync();
}

/* ======================================================================
 * Launcher Ednid Factory : « Édite … » chez les amis, carte « Reprendre »
 * ==================================================================== */
var ednidKey = null, ednidResumeTimer = null; // var : updateTitle peut tourner avant cette ligne
function ednidSync() {
  if (!window.ednid) return;
  const key = doc ? doc.name : '';
  if (key !== ednidKey) {
    ednidKey = key;
    window.ednid.presence(doc ? { details: `Édite ${doc.name}`, state: `${doc.w} × ${doc.h} px`, startedAt: Date.now() } : null);
  }
  // le dernier fichier ouvert ou enregistré (projet .pforge ou image) devient la carte « Reprendre »
  const file = doc && (doc.path || doc.exportPath);
  if (!file) return;
  clearTimeout(ednidResumeTimer);
  const d = doc;
  ednidResumeTimer = setTimeout(() => {
    if (d !== doc) return;
    let image = '';
    try {
      compose();
      const k = Math.min(1, 256 / Math.max(d.w, d.h));
      const c = makeCanvas(Math.max(1, Math.round(d.w * k)), Math.max(1, Math.round(d.h * k)));
      const x = c.getContext('2d');
      x.fillStyle = '#ffffff'; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(comp, 0, 0, c.width, c.height);
      image = c.toDataURL('image/jpeg', 0.8);
    } catch (e) { /* miniature facultative */ }
    window.ednid.resume({ title: d.name, subtitle: /\.pforge$/i.test(file) ? 'Projet PhotoDraw' : 'Image', path: file, image });
  }, 1500);
}
function refreshAll() { renderLayers(); renderHistory(); renderTabs(); updateStatus(); updateTitle(); requestRender(); }

function bindActs(root) {
  const acts = {
    new: newDialog, open: () => openFiles(false),
    layerNew: need(layerNew), layerDuplicate: need(layerDuplicate), layerUp: need(() => layerMove(1)), layerDown: need(() => layerMove(-1)),
    layerMerge: need(layerMerge), layerDelete: need(layerDelete),
    selectAll: need(selectAll), deselect: need(deselect), crop: need(cropToSelection),
    zoom100: need(zoom100), fit: need(fitView), zoomIn: need(() => zoomCenter(1.25)), zoomOut: need(() => zoomCenter(.8))
  };
  root.querySelectorAll('[data-act]').forEach(b => b.onclick = () => acts[b.dataset.act] && acts[b.dataset.act]());
}

/* ======================================================================
 * Fermeture de l'application
 * ==================================================================== */
async function requestAppClose() {
  const dirty = docs.filter(d => d.dirty);
  if (dirty.length) {
    const r = await showChoice('Quitter PhotoDraw', `${dirty.length} document${dirty.length > 1 ? 's ont' : ' a'} des modifications non enregistrées. Quitter quand même ?`,
      [{ id: 'quit', label: 'Quitter sans enregistrer' }, { id: 'cancel', label: 'Annuler', primary: true }]);
    if (r !== 'quit') return;
  }
  if (api) api.confirmClose(); else window.close();
}
window.__pfDirty = () => docs.some(d => d.dirty);
if (window.ednid && window.EdnidUI) {
  const accountEl = document.createElement('div');
  accountEl.id = 'ednidAccount';
  accountEl.className = 'ednid-account hidden';
  document.getElementById('menubar').appendChild(accountEl);
  EdnidUI.init({ accentVars: ['--accent', '--accent2'], accountEl });
}
if (api) {
  api.onCloseRequest(requestAppClose);
  api.onOpenPath(async p => { const f = await api.readFile(p); openFileResult(f); });
} else {
  window.addEventListener('beforeunload', e => { if (docs.some(d => d.dirty)) { e.preventDefault(); e.returnValue = ''; } });
}

/* ======================================================================
 * Démarrage
 * ==================================================================== */
function buildWelcome() {
  const p = $('#welcome-presets');
  PRESETS.slice(1, 10).forEach(([n, w, h]) => {
    const b = document.createElement('button');
    b.innerHTML = `${n}<small>${w} × ${h}</small>`;
    b.onclick = () => newDocument(w, h, '#ffffff', n);
    p.appendChild(b);
  });
  bindActs($('#welcome'));
  bindActs($('.layer-btns'));
}
window.addEventListener('DOMContentLoaded', () => {
  buildMenus();
  buildToolbar();
  buildColors();
  buildLayerProps();
  buildWelcome();
  setTool('brush');
  refreshAll();
});
