/* FILMROOM — app UI, gestures, history, saving */
(function () {
  'use strict';
  var PE = window.PE;
  var $ = function (id) { return document.getElementById(id); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  var view = $('view'), overlay = $('overlay');
  var vctx = view.getContext('2d');
  var octx = overlay.getContext('2d');
  var proc = null, pctx = null;
  var stage = $('stage');

  var S = {
    ready: false,
    full: null,
    base: null,
    ref: null,
    radiusScale: 1,
    geom: { rot: 0, flipH: false, crop: { x: 0, y: 0, w: 1, h: 1 } },
    adj: PE.defaultAdj(),
    filterId: 'none',
    filterStrength: 100,
    strokes: [],
    shape: PE.Shape.defaultValues(),
    face: null,
    faceState: 'idle',
    faceMsg: '',
    eraseBase: null,
    history: [],
    hIndex: -1,
    tab: 'filter',
    cat: 'all',
    tool: 'smooth',
    brushSize: 24,
    brushStrength: 55,
    compare: false,
    cropMode: false,
    draft: null,
    cropDrag: null,
    drawing: false,
    stroke: null,
    runner: null,
    cursor: null,
    view: { rect: { x: 0, y: 0, w: 1, h: 1 }, dpr: 1 },
    zoom: { z: 1, tx: 0, ty: 0 },
    thumbsDirty: true,
    maxDpr: 3,
    thumbCache: {},
    exportFile: null,
    exportUrl: null,
    exportCanvas: null,
    fileName: 'filmroom'
  };

  /* ---------------- small helpers ---------------- */
  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2200);
  }
  function busy(on, text) {
    var b = $('busy');
    if (on) { $('busy-text').textContent = text || '처리 중…'; b.classList.remove('hidden'); }
    else b.classList.add('hidden');
  }
  function nextFrame() {
    return new Promise(function (res) { requestAnimationFrame(function () { setTimeout(res, 0); }); });
  }
  function toBlob(canvas, type, q) {
    return new Promise(function (res, rej) {
      canvas.toBlob(function (b) { b ? res(b) : rej(new Error('toBlob failed')); }, type, q);
    });
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function cloneGeom(g) { return { rot: g.rot, flipH: g.flipH, crop: { x: g.crop.x, y: g.crop.y, w: g.crop.w, h: g.crop.h } }; }

  /* ---------------- image loading ---------------- */
  function decodeImage(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { res({ img: img, url: url }); };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('decode')); };
      img.src = url;
    });
  }

  function openFile(file) {
    if (!file) return Promise.resolve(false);
    busy(true, '사진 불러오는 중…');
    return decodeImage(file).then(function (r) {
      return nextFrame().then(function () {
        var full;
        try {
          full = PE.Editor.makeFullCanvas(r.img, PE.Editor.EXPORT_MAX);
        } finally {
          URL.revokeObjectURL(r.url);
        }
        S.full = full;
        S.ready = true;
        S.geom = { rot: 0, flipH: false, crop: { x: 0, y: 0, w: 1, h: 1 } };
        S.adj = PE.defaultAdj();
        S.filterId = 'none';
        S.filterStrength = 100;
        S.strokes = [];
        S.shape = PE.Shape.defaultValues();
        S.face = null;
        S.faceState = 'idle';
        S.faceMsg = '';
        S.eraseBase = null;
        S.history = [];
        S.hIndex = -1;
        S.cropMode = false;
        S.draft = null;
        $('crop-layer').classList.add('hidden');
        S.thumbCache = {};
        S.thumbsDirty = true;
        S.fileName = (file.name || 'photo').replace(/\.[^.]+$/, '');
        resetZoom(false);
        setShapePanel('idle');
        rebuildPreview();
        showEditor();
        buildFilterThumbs();
        renderPresetList();
        syncAll();
        pushHistory();
        setTabVisual('filter');
        render();
        return true;
      });
    }).catch(function (e) {
      console.error(e);
      toast('이 사진을 열 수 없어요. 다른 사진을 골라 주세요.');
      return false;
    }).then(function (ok) {
      busy(false);
      return ok;
    });
  }

  function showEditor() {
    $('empty').classList.add('hidden');
    $('hist-tools').classList.remove('hidden');
    $('btn-compare').classList.remove('hidden');
    $('zoom-badge').classList.remove('hidden');
    $('panel-wrap').classList.remove('hidden');
    $('tabs').classList.remove('hidden');
    $('btn-save').disabled = false;
    updateZoomBadge();
  }

  /* ---------------- base + render ---------------- */
  function activeBase() { return (S.draft && S.draft.base) ? S.draft.base : S.base; }

  var shapeFastBase = false;

  function rebuildPreview(opt) {
    var maxLong = (opt && opt.maxLong) || PE.Editor.PREVIEW_MAX;
    var r = PE.Editor.buildBase(S.full, S.geom, maxLong, S.strokes, true,
      { face: S.face, values: S.shape });
    S.base = r.base;
    S.ref = r.ref;
    S.eraseBase = r.erase;
    S.radiusScale = r.radiusScale;
    S.thumbsDirty = true;
    shapeFastBase = maxLong < PE.Editor.PREVIEW_MAX;
  }

  /* slider dragging uses a smaller preview; restore full quality before any
   * other editing step or save. */
  function ensureFullPreview() {
    if (!shapeFastBase) return;
    rebuildPreview();
    drawCursor();
    render({ fast: false });
  }

  function fitRect(iw, ih, cw, ch, pad) {
    pad = pad || 0;
    var aw = Math.max(10, cw - pad * 2), ah = Math.max(10, ch - pad * 2);
    var s = Math.min(aw / iw, ah / ih);
    var w = iw * s, h = ih * s;
    return { x: (cw - w) / 2, y: (ch - h) / 2, w: w, h: h };
  }

  function ensureSize() {
    var cw = stage.clientWidth, ch = stage.clientHeight;
    var dpr = Math.min(S.maxDpr || 2, window.devicePixelRatio || 1);
    var bw = Math.max(2, Math.round(cw * dpr)), bh = Math.max(2, Math.round(ch * dpr));
    if (view.width !== bw || view.height !== bh) { view.width = bw; view.height = bh; }
    if (overlay.width !== bw || overlay.height !== bh) { overlay.width = bw; overlay.height = bh; }
    return { cw: cw, ch: ch, dpr: dpr };
  }

  var renderPending = false, renderFastFlag = false;
  function scheduleRender(fast) {
    if (fast) renderFastFlag = true;
    if (renderPending) return;
    renderPending = true;
    requestAnimationFrame(function () {
      renderPending = false;
      var f = renderFastFlag;
      renderFastFlag = false;
      render({ fast: f });
    });
  }

  function viewportGeom(dims, src) {
    var base = fitRect(src.width, src.height, dims.cw, dims.ch, 10);
    var z = S.zoom.z;
    /* the fitted rect is centred in the stage, so zooming stays centred on it */
    var rect = {
      x: dims.cw / 2 + S.zoom.tx - base.w * z / 2,
      y: dims.ch / 2 + S.zoom.ty - base.h * z / 2,
      w: base.w * z,
      h: base.h * z
    };
    return { base: base, rect: rect };
  }

  function clampPan() {
    var b = activeBase();
    if (!b) return;
    var cw = stage.clientWidth, ch = stage.clientHeight;
    var base = fitRect(b.width, b.height, cw, ch, 10);
    var z = S.zoom.z;
    var maxX = Math.max(0, (base.w * z - cw) / 2);
    var maxY = Math.max(0, (base.h * z - ch) / 2);
    S.zoom.tx = clamp(S.zoom.tx, -maxX, maxX);
    S.zoom.ty = clamp(S.zoom.ty, -maxY, maxY);
    if (z <= 1.0001) { S.zoom.z = 1; S.zoom.tx = 0; S.zoom.ty = 0; }
  }

  function resetZoom(render) {
    S.zoom.z = 1; S.zoom.tx = 0; S.zoom.ty = 0;
    updateZoomBadge();
    if (render !== false) scheduleRender(false);
  }

  function updateZoomBadge() {
    var el = $('zoom-badge');
    if (!el) return;
    var z = S.zoom.z;
    el.textContent = (z < 1.05 ? '1.0' : z.toFixed(1)) + 'x';
    el.classList.toggle('on', z > 1.05);
  }

  function render(opts) {
    opts = opts || {};
    if (!S.ready || !S.base) return;
    clampPan();
    var dims = ensureSize();
    var src = activeBase();
    var geom = viewportGeom(dims, src);
    var rect = geom.rect;
    S.view = { rect: rect, base: geom.base, dpr: dims.dpr, cw: dims.cw, ch: dims.ch, z: S.zoom.z };

    /* only the part of the photo that is on screen is rendered, so zooming in
     * keeps a 1:1 pixel mapping instead of blowing up the buffer */
    var vx0 = Math.max(0, rect.x), vy0 = Math.max(0, rect.y);
    var vx1 = Math.min(dims.cw, rect.x + rect.w), vy1 = Math.min(dims.ch, rect.y + rect.h);
    var vw = vx1 - vx0, vh = vy1 - vy0;
    if (vw < 1 || vh < 1) return;

    var scale = opts.fast ? 0.6 : 1;
    var tw = Math.max(2, Math.round(vw * dims.dpr * scale));
    var th = Math.max(2, Math.round(vh * dims.dpr * scale));
    var kx = tw / (vw / rect.w * src.width);   /* proc px per source px */
    var ky = th / (vh / rect.h * src.height);
    var sx = (vx0 - rect.x) / rect.w * src.width;
    var sy = (vy0 - rect.y) / rect.h * src.height;
    var sw = vw / rect.w * src.width;
    var sh = vh / rect.h * src.height;

    if (!proc) proc = PE.newCanvas(2, 2);
    proc.width = tw; proc.height = th;
    pctx = PE.ctx(proc, true);

    if (S.compare) {
      var ref = (S.draft && S.draft.ref) ? S.draft.ref : S.ref;
      if (ref) {
        var rx = sx / src.width * ref.width, ry = sy / src.height * ref.height;
        pctx.drawImage(ref, rx, ry, sw / src.width * ref.width, sh / src.height * ref.height, 0, 0, tw, th);
      } else {
        pctx.drawImage(src, sx, sy, sw, sh, 0, 0, tw, th);
      }
    } else {
      pctx.imageSmoothingEnabled = true;
      pctx.imageSmoothingQuality = opts.fast ? 'low' : 'high';
      pctx.drawImage(src, sx, sy, sw, sh, 0, 0, tw, th);
      var pipeline = PE.buildPipeline(S.adj, PE.getPreset(S.filterId), S.filterStrength);
      if (!pipeline.flat || pipeline.sharpen > 0) {
        var img = pctx.getImageData(0, 0, tw, th);
        PE.processPixels(img.data, tw, th, pipeline, {
          offX: sx * kx, offY: sy * ky,
          fullW: src.width * kx, fullH: src.height * ky
        });
        if (!opts.fast && pipeline.sharpen > 0) PE.sharpen(img.data, tw, th, pipeline.sharpen);
        pctx.putImageData(img, 0, 0);
      }
    }

    vctx.setTransform(1, 0, 0, 1, 0, 0);
    vctx.clearRect(0, 0, view.width, view.height);
    vctx.imageSmoothingEnabled = true;
    vctx.imageSmoothingQuality = 'high';
    vctx.drawImage(proc, vx0 * dims.dpr, vy0 * dims.dpr, vw * dims.dpr, vh * dims.dpr);

    if (S.cropMode) layoutCrop();
    drawCursor();
  }

  function drawCursor() {
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, overlay.width, overlay.height);
    if (!S.ready || S.tab !== 'brush' || S.cropMode || !S.cursor || S.compare) return;
    var dpr = S.view.dpr, rect = S.view.rect, base = activeBase();
    var rBase = brushRadiusPx();
    var rc = rBase * (rect.w / base.width);
    var x = (rect.x + S.cursor.u * rect.w) * dpr;
    var y = (rect.y + S.cursor.v * rect.h) * dpr;
    octx.beginPath();
    octx.arc(x, y, Math.max(4, rc * dpr), 0, Math.PI * 2);
    octx.strokeStyle = 'rgba(255,255,255,.92)';
    octx.lineWidth = 1.5 * dpr;
    octx.stroke();
    octx.beginPath();
    octx.arc(x, y, Math.max(1.5, rc * dpr * 0.32), 0, Math.PI * 2);
    octx.strokeStyle = 'rgba(255,255,255,.35)';
    octx.lineWidth = 1 * dpr;
    octx.stroke();
  }

  function brushRadiusPx() {
    return Math.max(2, (S.brushSize / 200) * (S.radiusScale || 1));
  }

  /* ---------------- history ---------------- */
  function snapshot() {
    return {
      adj: clone(S.adj),
      filterId: S.filterId,
      filterStrength: S.filterStrength,
      geom: cloneGeom(S.geom),
      shape: clone(S.shape),
      strokes: S.strokes.map(function (s) {
        return { tool: s.tool, size: s.size, strength: s.strength, points: s.points.map(function (p) { return [p[0], p[1]]; }) };
      })
    };
  }

  function pushHistory() {
    if (!S.ready) return;
    var snap = snapshot();
    if (S.hIndex >= 0 && S.history[S.hIndex]) {
      try {
        if (JSON.stringify(S.history[S.hIndex]) === JSON.stringify(snap)) { updateHistButtons(); return; }
      } catch (e) { }
    }
    if (S.hIndex < S.history.length - 1) S.history.length = S.hIndex + 1;
    S.history.push(snap);
    S.hIndex = S.history.length - 1;
    if (S.history.length > 60) { S.history.shift(); S.hIndex--; }
    updateHistButtons();
  }

  function applySnapshot(sn) {
    S.adj = clone(sn.adj);
    S.filterId = sn.filterId;
    S.filterStrength = sn.filterStrength;
    S.geom = cloneGeom(sn.geom);
    S.shape = clone(sn.shape || PE.Shape.defaultValues());
    syncShapeUI();
    S.strokes = sn.strokes.map(function (s) {
      return { tool: s.tool, size: s.size, strength: s.strength, points: s.points.map(function (p) { return [p[0], p[1]]; }) };
    });
    S.thumbsDirty = true;
    rebuildPreview();
    syncAll();
    renderPresetList();
    render();
  }

  function undo() {
    if (S.hIndex <= 0 || S.drawing) return;
    S.hIndex--;
    applySnapshot(S.history[S.hIndex]);
    updateHistButtons();
  }
  function redo() {
    if (S.hIndex >= S.history.length - 1 || S.drawing) return;
    S.hIndex++;
    applySnapshot(S.history[S.hIndex]);
    updateHistButtons();
  }
  function updateHistButtons() {
    $('btn-undo').disabled = S.hIndex <= 0;
    $('btn-redo').disabled = S.hIndex >= S.history.length - 1;
  }

  /* ---------------- filter UI ---------------- */
  function buildFilterThumbs() {
    S.thumbCache = {};
    if (!S.ref) return;
    var cache = S.thumbCache;
    cache['none'] = PE.makeThumb(S.ref, 64, null);
    for (var i = 0; i < PE.PRESETS.length; i++) {
      var p = PE.PRESETS[i];
      cache[p.id] = PE.makeThumb(S.ref, 64, p);
    }
    S.thumbsDirty = false;
  }

  function buildCategoryChips() {
    var box = $('cats');
    box.innerHTML = '';
    PE.CATEGORIES.forEach(function (c) {
      var b = document.createElement('button');
      b.className = 'chip' + (S.cat === c.id ? ' on' : '');
      b.textContent = c.name;
      b.dataset.cat = c.id;
      b.addEventListener('click', function () {
        S.cat = c.id;
        $$('.chip', box).forEach(function (el) { el.classList.toggle('on', el.dataset.cat === c.id); });
        renderPresetList();
      });
      box.appendChild(b);
    });
  }

  function renderPresetList() {
    var box = $('presets');
    box.innerHTML = '';
    if (S.thumbsDirty || !S.thumbCache['none']) buildFilterThumbs();
    var items = [{ id: 'none', name: '원본' }];
    for (var i = 0; i < PE.PRESETS.length; i++) {
      if (S.cat === 'all' || PE.PRESETS[i].cat === S.cat) items.push(PE.PRESETS[i]);
    }
    var activeEl = null;
    items.forEach(function (p) {
      var el = document.createElement('button');
      el.className = 'preset' + (S.filterId === p.id ? ' on' : '');
      el.dataset.pid = p.id;
      var c = document.createElement('canvas');
      c.width = 64; c.height = 64;
      var cc = c.getContext('2d');
      var thumb = S.thumbCache[p.id];
      if (thumb) cc.drawImage(thumb, 0, 0);
      var sp = document.createElement('span');
      sp.textContent = p.name;
      el.appendChild(c);
      el.appendChild(sp);
      el.addEventListener('click', function () { setFilter(p.id); });
      box.appendChild(el);
      if (S.filterId === p.id) activeEl = el;
    });
    if (activeEl && activeEl.scrollIntoView) {
      try { activeEl.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'auto' }); } catch (e) { }
    }
  }

  function setFilter(id) {
    S.filterId = id;
    $$('.preset', $('presets')).forEach(function (el) { el.classList.toggle('on', el.dataset.pid === id); });
    var p = PE.getPreset(id);
    var nameEl = $('filter-name');
    if (p) { nameEl.textContent = p.name + (S.filterStrength < 100 ? ' · ' + S.filterStrength + '%' : ''); nameEl.classList.remove('hidden'); }
    else nameEl.classList.add('hidden');
    updateStrengthState();
    pushHistory();
    scheduleRender(false);
  }

  function updateStrengthState() {
    var has = !!PE.getPreset(S.filterId);
    var row = $('filter-strength').closest('.slider-row');
    if (row) row.classList.toggle('disabled', !has);
    $('filter-strength').disabled = !has;
  }

  /* ---------------- adjust UI ---------------- */
  var adjustEls = {};

  function fmtVal(key, v) {
    if (key === 'sharpen' || key === 'vignette' || key === 'grain' || key === 'fade') return String(Math.round(v));
    return (v > 0 ? '+' : '') + Math.round(v);
  }

  function buildAdjustUI() {
    var box = $('adjust-sliders');
    box.innerHTML = '';
    adjustEls = {};
    PE.ADJ_DEFS.forEach(function (d) {
      var row = document.createElement('div');
      row.className = 'slider-row';
      var lab = document.createElement('span');
      lab.className = 'sl-label';
      lab.textContent = d.label;
      var inp = document.createElement('input');
      inp.type = 'range';
      inp.min = d.min; inp.max = d.max; inp.step = 1;
      inp.value = S.adj[d.key] || 0;
      inp.setAttribute('aria-label', d.label);
      var val = document.createElement('span');
      val.className = 'sl-val';
      val.textContent = fmtVal(d.key, S.adj[d.key] || 0);

      inp.addEventListener('input', function () {
        S.adj[d.key] = +inp.value;
        val.textContent = fmtVal(d.key, S.adj[d.key]);
        scheduleRender(true);
      });
      inp.addEventListener('change', function () {
        val.textContent = fmtVal(d.key, S.adj[d.key]);
        pushHistory();
        scheduleRender(false);
      });
      row.appendChild(lab); row.appendChild(inp); row.appendChild(val);
      box.appendChild(row);
      adjustEls[d.key] = { inp: inp, val: val };
    });
  }

  function syncAdjustUI() {
    PE.ADJ_DEFS.forEach(function (d) {
      var e = adjustEls[d.key];
      if (!e) return;
      e.inp.value = S.adj[d.key] || 0;
      e.val.textContent = fmtVal(d.key, S.adj[d.key] || 0);
    });
  }

  function animateAdj(target) {
    var from = {}, keys = [];
    PE.ADJ_DEFS.forEach(function (d) { from[d.key] = S.adj[d.key] || 0; keys.push(d.key); });
    var t0 = performance.now(), dur = 420;
    function step(now) {
      var t = Math.min(1, (now - t0) / dur);
      var e = t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
      keys.forEach(function (k) {
        S.adj[k] = Math.round(from[k] + ((target[k] || 0) - from[k]) * e);
      });
      syncAdjustUI();
      scheduleRender(true);
      if (t < 1) requestAnimationFrame(step);
      else { pushHistory(); render({ fast: false }); }
    }
    requestAnimationFrame(step);
  }

  function autoEnhance() {
    if (!S.ready) return;
    var src = S.ref || S.base;
    var sug = PE.analyze(src);
    animateAdj(sug);
    toast('자동 보정을 적용했어요');
  }

  /* ---------------- brush UI ---------------- */
  var TOOL_ICONS = {
    smooth: '<path d="M3 9c2.2-2.6 4.6-2.6 6.8 0s4.6 2.6 6.8 0"/><path d="M3 14.5c2.2-2.6 4.6-2.6 6.8 0s4.6 2.6 6.8 0"/><path d="M3 4c2.2-2.6 4.6-2.6 6.8 0"/>',
    brighten: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.1 5.1l1.4 1.4M17.5 17.5l1.4 1.4M18.9 5.1l-1.4 1.4M6.5 17.5l-1.4 1.4"/>',
    push: '<path d="M12 20V5"/><path d="M6 11l6-6 6 6"/>',
    shrink: '<path d="M9 3v6H3"/><path d="M15 3v6h6"/><path d="M9 21v-6H3"/><path d="M15 21v-6h6"/>',
    enlarge: '<circle cx="10.5" cy="10.5" r="6.2"/><path d="M10.5 7.8v5.4M7.8 10.5h5.4"/><path d="M15.2 15.2L20.5 20.5"/>',
    mosaic: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.4"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.4"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.4"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.4"/>',
    erase: '<path d="M12 20H4.5l7.8-7.8a3 3 0 0 1 4.2 0l1.5 1.5a3 3 0 0 1 0 4.2L14 20z"/><path d="M9.5 20H20"/>'
  };

  function buildBrushUI() {
    var box = $('brush-tools');
    box.innerHTML = '';
    PE.Brush.TOOLS.forEach(function (t) {
      var b = document.createElement('button');
      b.className = 'tool' + (S.tool === t.id ? ' on' : '');
      b.dataset.tool = t.id;
      b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + TOOL_ICONS[t.id] + '</svg><span>' + t.name + '</span>';
      b.addEventListener('click', function () {
        S.tool = t.id;
        $$('.tool', box).forEach(function (el) { el.classList.toggle('on', el.dataset.tool === t.id); });
        $('brush-tip').textContent = t.tip;
      });
      box.appendChild(b);
    });
  }

  /* ---------------- shape (auto face) UI ---------------- */
  var shapeEls = {};

  function buildShapeUI() {
    var box = $('shape-sliders');
    box.innerHTML = '';
    shapeEls = {};
    PE.Shape.SLIDERS.forEach(function (d) {
      var row = document.createElement('div');
      row.className = 'slider-row';
      var lab = document.createElement('span');
      lab.className = 'sl-label';
      lab.textContent = d.label;
      var inp = document.createElement('input');
      inp.type = 'range';
      inp.min = 0; inp.max = 100; inp.step = 1;
      inp.value = S.shape[d.key] || 0;
      inp.setAttribute('aria-label', d.label);
      var val = document.createElement('span');
      val.className = 'sl-val';
      val.textContent = String(S.shape[d.key] || 0);

      inp.addEventListener('input', function () {
        S.shape[d.key] = +inp.value;
        val.textContent = String(S.shape[d.key]);
        scheduleShapePresetSave();
        queueShapeRender();
      });
      inp.addEventListener('change', function () {
        val.textContent = String(S.shape[d.key]);
        pushHistory();
        refreshAfterShape(false);
      });
      row.appendChild(lab); row.appendChild(inp); row.appendChild(val);
      box.appendChild(row);
      shapeEls[d.key] = { inp: inp, val: val };
    });
  }

  function syncShapeUI() {
    PE.Shape.SLIDERS.forEach(function (d) {
      var e = shapeEls[d.key];
      if (!e) return;
      e.inp.value = S.shape[d.key] || 0;
      e.val.textContent = String(S.shape[d.key] || 0);
    });
  }

  var shapeQueued = false;
  function queueShapeRender() {
    if (shapeQueued) return;
    shapeQueued = true;
    requestAnimationFrame(function () {
      shapeQueued = false;
      refreshAfterShape(true);
    });
  }

  function refreshAfterShape(fast) {
    if (!S.ready) return;
    rebuildPreview(fast ? { maxLong: 1000 } : null);
    drawCursor();
    if (fast) scheduleRender(true);
    else render({ fast: false });
  }

  function setShapePanel(mode, msg) {
    if (msg) S.faceMsg = msg;
    $('shape-status').classList.toggle('hidden', mode !== 'loading');
    $('shape-sliders').classList.toggle('hidden', mode !== 'ready');
    $('shape-error').classList.toggle('hidden', mode !== 'noface' && mode !== 'error');
    $('shape-foot').classList.toggle('hidden', mode !== 'ready');
    if (S.faceMsg) $('shape-error-text').textContent = S.faceMsg;
  }

  function ensureFace(force) {
    if (!S.ready) return Promise.resolve(false);
    if (!force) {
      if (S.faceState === 'ready') return Promise.resolve(true);
      if (S.faceState === 'noface' || S.faceState === 'error') { setShapePanel(S.faceState); return Promise.resolve(false); }
      if (S.faceState === 'loading') return Promise.resolve(false);
    }
    var myFull = S.full;
    S.faceState = 'loading';
    setShapePanel('loading');
    $('shape-status-text').textContent = '얼굴 인식 엔진을 불러오는 중이에요…';
    return PE.Shape.load().then(function () {
      if (S.full !== myFull) return false;
      $('shape-status-text').textContent = '얼굴을 찾는 중이에요…';
      return nextFrame().then(function () { return PE.Shape.detect(myFull); });
    }).then(function (pts) {
      if (S.full !== myFull || S.faceState !== 'loading') return false;
      if (!pts) {
        S.face = null;
        S.faceState = 'noface';
        setShapePanel('noface', '얼굴을 찾지 못했어요. 수동 터치 보정을 이용해 주세요.');
        return false;
      }
      S.face = pts;
      S.faceState = 'ready';
      setShapePanel('ready');
      if (PE.Shape.isActive(S.shape)) refreshAfterShape(false);
      return true;
    }).catch(function (err) {
      if (window.console) console.warn('face detect failed', err);
      if (S.full !== myFull) return false;
      S.face = null;
      S.faceState = 'error';
      setShapePanel('error', '얼굴 인식 엔진을 불러오지 못했어요. 인터넷에 연결한 뒤 다시 시도하거나, 수동 터치 보정을 이용해 주세요.');
      return false;
    });
  }

  /* ---------------- crop ---------------- */
  var RATIOS = [
    { id: 'free', label: '자유', v: 0 },
    { id: '1:1', label: '1:1', v: 1 },
    { id: '4:5', label: '4:5', v: 4 / 5 },
    { id: '9:16', label: '9:16', v: 9 / 16 },
    { id: '3:4', label: '3:4', v: 3 / 4 }
  ];

  function buildCropUI() {
    var box = $('ratios');
    box.innerHTML = '';
    RATIOS.forEach(function (r) {
      var b = document.createElement('button');
      b.className = 'chip' + (r.id === 'free' ? ' on' : '');
      b.textContent = r.label;
      b.dataset.ratio = r.id;
      b.addEventListener('click', function () {
        if (!S.draft) return;
        setRatio(r.v);
        updateRatioChips();
      });
      box.appendChild(b);
    });
  }

  function updateRatioChips() {
    var v = S.draft ? S.draft.ratio : 0;
    var id = 'free';
    for (var i = 0; i < RATIOS.length; i++) {
      if (Math.abs(RATIOS[i].v - v) < 0.001 && RATIOS[i].v !== 0) id = RATIOS[i].id;
    }
    $$('.chip', $('ratios')).forEach(function (el) { el.classList.toggle('on', el.dataset.ratio === id); });
  }

  function setRatio(v) {
    S.draft.ratio = v || 0;
    var W = S.draft.base.width, H = S.draft.base.height;
    if (v) {
      var unit = W / H;
      var bw, bh;
      if (v >= unit) { bw = 1; bh = unit / v; }
      else { bh = 1; bw = v / unit; }
      S.draft.box = { x: (1 - bw) / 2, y: (1 - bh) / 2, w: bw, h: bh };
    } else {
      S.draft.box = { x: 0, y: 0, w: 1, h: 1 };
    }
    updateCropFrame();
  }

  function enterCrop() {
    if (!S.ready || S.cropMode) return;
    resetZoom(false);
    S.cropMode = true;
    S.compare = false;
    $('btn-compare').classList.remove('on');
    S.draft = {
      geom: cloneGeom(S.geom),
      base: null, ref: null,
      box: { x: S.geom.crop.x, y: S.geom.crop.y, w: S.geom.crop.w, h: S.geom.crop.h },
      ratio: 0
    };
    rebuildDraftBase();
    setTabVisual('crop');
    $('crop-layer').classList.remove('hidden');
    $('hist-tools').classList.add('hidden');
    $('zoom-badge').classList.add('hidden');
    $('btn-compare').classList.add('hidden');
    $('filter-name').classList.add('hidden');
    $('btn-save').disabled = true;
    updateRatioChips();
    render();
    updateCropFrame();
  }

  function rebuildDraftBase() {
    var show = { rot: S.draft.geom.rot, flipH: S.draft.geom.flipH, crop: { x: 0, y: 0, w: 1, h: 1 } };
    var r = PE.Editor.buildBase(S.full, show, PE.Editor.PREVIEW_MAX, S.strokes, false,
      { face: S.face, values: S.shape });
    S.draft.base = r.base;
    S.draft.ref = r.ref;
    S.draft.show = show;
    S.draft.size = PE.Editor.rotatedSize(S.full, show);
  }

  function exitCrop(apply) {
    if (!S.cropMode) return;
    if (apply) {
      var b = S.draft.box;
      S.geom = { rot: S.draft.geom.rot, flipH: S.draft.geom.flipH, crop: { x: b.x, y: b.y, w: b.w, h: b.h } };
    }
    S.cropMode = false;
    S.draft = null;
    $('crop-layer').classList.add('hidden');
    $('hist-tools').classList.remove('hidden');
    $('zoom-badge').classList.remove('hidden');
    $('btn-compare').classList.remove('hidden');
    $('btn-save').disabled = false;
    var preset = PE.getPreset(S.filterId);
    if (preset) $('filter-name').classList.remove('hidden');
    rebuildPreview();
    if (apply) pushHistory();
    setTabVisual('filter');
    render();
  }

  function layoutCrop() {
    if (!S.cropMode || !S.draft) return;
    var rect = S.view.rect;
    var layer = $('crop-layer');
    layer.style.left = rect.x + 'px';
    layer.style.top = rect.y + 'px';
    layer.style.width = rect.w + 'px';
    layer.style.height = rect.h + 'px';
    updateCropFrame();
  }

  function updateCropFrame() {
    if (!S.draft) return;
    var b = S.draft.box;
    var f = $('crop-frame');
    f.style.left = (b.x * 100) + '%';
    f.style.top = (b.y * 100) + '%';
    f.style.width = (b.w * 100) + '%';
    f.style.height = (b.h * 100) + '%';
    var dim = S.draft.size || { w: S.full.width, h: S.full.height };
    var pxW = Math.max(1, Math.round(b.w * dim.w));
    var pxH = Math.max(1, Math.round(b.h * dim.h));
    $('crop-size').textContent = pxW + ' × ' + pxH;
  }

  function cropPoint(e) {
    var layer = $('crop-layer').getBoundingClientRect();
    return {
      x: clamp((e.clientX - layer.left) / layer.width, 0, 1),
      y: clamp((e.clientY - layer.top) / layer.height, 0, 1),
      lw: layer.width, lh: layer.height, lx: layer.left, ly: layer.top
    };
  }

  function onCropDown(e) {
    if (!S.cropMode || !S.draft) return;
    e.preventDefault();
    var h = (e.target && e.target.dataset) ? e.target.dataset.h : null;
    var p = cropPoint(e);
    S.cropDrag = {
      mode: h || 'move',
      box: { x: S.draft.box.x, y: S.draft.box.y, w: S.draft.box.w, h: S.draft.box.h },
      sx: p.x, sy: p.y, lw: p.lw, lh: p.lh, lx: p.lx, ly: p.ly
    };
    try { $('crop-layer').setPointerCapture(e.pointerId); } catch (err) { }
  }

  function onCropMove(e) {
    var d = S.cropDrag;
    if (!d || !S.draft) return;
    e.preventDefault();
    var p = cropPoint(e);
    if (d.mode === 'move') {
      var nx = clamp(d.box.x + (p.x - d.sx), 0, 1 - d.box.w);
      var ny = clamp(d.box.y + (p.y - d.sy), 0, 1 - d.box.h);
      S.draft.box = { x: nx, y: ny, w: d.box.w, h: d.box.h };
      updateCropFrame();
      return;
    }

    var ax = (d.mode === 'nw' || d.mode === 'sw') ? d.box.x + d.box.w : d.box.x;
    var ay = (d.mode === 'nw' || d.mode === 'ne') ? d.box.y + d.box.h : d.box.y;
    var dirX = (d.mode === 'ne' || d.mode === 'se') ? 1 : -1;
    var dirY = (d.mode === 'sw' || d.mode === 'se') ? 1 : -1;

    var w = Math.abs(p.x - ax);
    var h = Math.abs(p.y - ay);
    var maxW = dirX > 0 ? 1 - ax : ax;
    var maxH = dirY > 0 ? 1 - ay : ay;
    var minW = 0.08, minH = 0.07;

    var ratio = S.draft.ratio;
    var unit = (d.lw / d.lh); /* px aspect of the displayed image */

    if (ratio) {
      /* h = w * unit / ratio */
      w = Math.max(w, minW);
      h = w * unit / ratio;
      if (h > maxH) { h = maxH; w = h * ratio / unit; }
      if (w > maxW) { w = maxW; h = w * unit / ratio; }
      if (h < minH) { h = minH; w = h * ratio / unit; }
      if (w < minW) { w = minW; h = w * unit / ratio; }
    } else {
      w = clamp(w, minW, Math.max(minW, maxW));
      h = clamp(h, minH, Math.max(minH, maxH));
    }

    S.draft.box = {
      x: dirX > 0 ? ax : ax - w,
      y: dirY > 0 ? ay : ay - h,
      w: w, h: h
    };
    updateCropFrame();
  }

  function onCropUp(e) {
    if (!S.cropDrag) return;
    S.cropDrag = null;
    try { $('crop-layer').releasePointerCapture(e.pointerId); } catch (err) { }
  }

  /* ---------------- brush drawing ---------------- */
  var pointers = new Map();
  var pinch = null;
  var gestureLock = false;
  var lastTap = null;

  function pinchGeometry() {
    var b = activeBase();
    var cw = stage.clientWidth, ch = stage.clientHeight;
    var base = b ? fitRect(b.width, b.height, cw, ch, 10) : null;
    return { base: base, cw: cw, ch: ch, sr: stage.getBoundingClientRect() };
  }

  function screenToUV(clientX, clientY) {
    var g = pinchGeometry();
    if (!g.base) return null;
    var lx = clientX - g.sr.left, ly = clientY - g.sr.top;
    var z = S.zoom.z;
    return {
      u: 0.5 + (lx - g.cw / 2 - S.zoom.tx) / (g.base.w * z),
      v: 0.5 + (ly - g.ch / 2 - S.zoom.ty) / (g.base.h * z)
    };
  }

  function beginPinch() {
    var ids = Array.from(pointers.keys());
    if (ids.length < 2) return;
    var a = pointers.get(ids[0]), b = pointers.get(ids[1]);
    var d = Math.max(1, Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y)));
    var mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    pinch = { d0: d, z0: S.zoom.z, anchor: screenToUV(mx, my) || { u: 0.5, v: 0.5 } };
    gestureLock = true;
    try { stage.setPointerCapture(ids[0]); } catch (err) { }
    try { stage.setPointerCapture(ids[1]); } catch (err) { }
  }

  function updatePinch() {
    var ids = Array.from(pointers.keys());
    if (!pinch || ids.length < 2) return;
    var a = pointers.get(ids[0]), b = pointers.get(ids[1]);
    var d = Math.max(1, Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y)));
    var mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    var g = pinchGeometry();
    if (!g.base) return;
    var z = clamp(pinch.z0 * (d / pinch.d0), 1, 5);
    var lx = mx - g.sr.left, ly = my - g.sr.top;
    S.zoom.z = z;
    S.zoom.tx = lx - g.cw / 2 - (pinch.anchor.u - 0.5) * g.base.w * z;
    S.zoom.ty = ly - g.ch / 2 - (pinch.anchor.v - 0.5) * g.base.h * z;
    clampPan();
    updateZoomBadge();
    scheduleRender(true);
  }

  /* a second finger cancels whatever the first finger was painting */
  function cancelLiveStroke() {
    if (!S.drawing && !S.stroke) return;
    var wasLive = !!(S.stroke && S.stroke.__live);
    S.drawing = false;
    S.runner = null;
    if (S.stroke) S.stroke.__live = false;
    S.stroke = null;
    if (wasLive) {
      var last = S.strokes[S.strokes.length - 1];
      if (last) S.strokes.pop();
      rebuildPreview();
      scheduleRender(false);
      drawCursor();
    }
  }

  function registerTap(e) {
    if (!S.ready || S.zoom.z <= 1.05 || S.tab === 'brush') { lastTap = null; return; }
    var now = performance.now();
    if (lastTap && now - lastTap.t < 320 &&
      Math.abs(e.clientX - lastTap.x) < 26 && Math.abs(e.clientY - lastTap.y) < 26) {
      lastTap = null;
      resetZoom(true);
      toast('배율을 1.0x로 되돌렸어요');
      return;
    }
    lastTap = { t: now, x: e.clientX, y: e.clientY };
  }

  function pointFromEvent(e) {
    var rect = S.view.rect;
    var sr = stage.getBoundingClientRect();
    var x = e.clientX - sr.left, y = e.clientY - sr.top;
    return { u: (x - rect.x) / rect.w, v: (y - rect.y) / rect.h };
  }

  function onDrawDown(e) {
    if (!S.ready || S.cropMode || S.tab !== 'brush' || S.compare || S.drawing) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    ensureFullPreview();
    var first = pointFromEvent(e);
    if (first.u < -0.03 || first.u > 1.03 || first.v < -0.03 || first.v > 1.03) return;
    e.preventDefault();
    try { stage.setPointerCapture(e.pointerId); } catch (err) { }

    var base = activeBase();
    S.drawing = true;
    S.stroke = {
      tool: S.tool,
      size: S.brushSize / 200,
      strength: S.brushStrength / 100,
      points: []
    };
    S.strokes.push(S.stroke);
    S.stroke.__live = true;
    S.runner = PE.Brush.createRunner(base, S.eraseBase || S.ref, {
      tool: S.tool,
      radius: brushRadiusPx(),
      strength: S.brushStrength / 100
    });
    addDrawPoint(e);
    drawCursor();
    scheduleRender(true);
  }

  function addDrawPoint(e) {
    if (!S.drawing || !S.stroke) return;
    var base = activeBase();
    var p = pointFromEvent(e);
    S.cursor = p;
    var bx = p.u * base.width, by = p.v * base.height;
    var n = PE.Editor.baseToOriginal(S.geom, bx, by, base.width, base.height);
    S.stroke.points.push(n);
    S.runner.add(bx, by);
  }

  function onDrawMove(e) {
    if (!S.drawing) return;
    e.preventDefault();
    var events = (typeof e.getCoalescedEvents === 'function') ? e.getCoalescedEvents() : null;
    if (events && events.length) {
      for (var i = 0; i < events.length; i++) addDrawPoint(events[i]);
    } else {
      addDrawPoint(e);
    }
    scheduleRender(true);
  }

  function onDrawUp(e) {
    if (!S.drawing) return;
    S.drawing = false;
    if (S.runner) S.runner.end();
    S.runner = null;
    try { stage.releasePointerCapture(e.pointerId); } catch (err) { }
    if (S.stroke && S.stroke.points.length) {
      S.stroke.__live = false;
      pushHistory();
      S.thumbsDirty = true;
    }
    S.stroke = null;
    scheduleRender(false);
  }

  /* ---------------- camera mode ---------------- */
  var shapePresetTimer = null;

  function scheduleShapePresetSave() {
    if (!PE.ShapePreset) return;
    clearTimeout(shapePresetTimer);
    shapePresetTimer = setTimeout(function () {
      if (!PE.Shape.isActive(S.shape)) return;
      PE.ShapePreset.save(S.shape);
      if (PE.Camera && PE.Camera.refreshShape) PE.Camera.refreshShape();
    }, 600);
  }

  function saveShapePresetNow() {
    if (!PE.ShapePreset) { toast('프리셋을 저장할 수 없어요'); return; }
    if (!S.ready) { toast('사진을 열고 성형 수치를 맞춰 주세요'); return; }
    if (!PE.Shape.isActive(S.shape)) { toast('성형 수치가 모두 0이라 저장할 게 없어요'); return; }
    PE.ShapePreset.save(S.shape);
    if (PE.Camera && PE.Camera.refreshShape) PE.Camera.refreshShape();
    toast('카메라 성형 프리셋으로 저장했어요 · ' + PE.ShapePreset.summary());
  }

  function hasEdits() {
    return S.ready && (S.strokes.length > 0 || S.hIndex > 0);
  }

  function openCameraMode() {
    if (!PE.Camera) { toast('카메라를 불러오지 못했어요'); return; }
    if (S.cropMode) exitCrop(false);
    PE.Camera.open();
  }

  /* a shot from the camera: open it, then apply the filter the user picked in
   * the camera and run the saved shaping preset on the detected face */
  function applyCameraShot(file, opts) {
    busy(true, '촬영한 사진 준비 중…');
    return openFile(file).then(function (ok) {
      if (!ok) return false;
      var shape = (opts && opts.shape) || null;
      if (shape && PE.Shape.isActive(shape)) {
        PE.Shape.SLIDERS.forEach(function (d) {
          S.shape[d.key] = clamp(Math.round(+shape[d.key] || 0), 0, 100);
        });
        syncShapeUI();
      }
      if (opts && typeof opts.filterId === 'string') {
        S.filterId = opts.filterId;
        S.filterStrength = (typeof opts.strength === 'number') ? opts.strength : 100;
      }
      rebuildPreview();
      syncAll();
      renderPresetList();
      render();
      pushHistory();

      if (!PE.Shape.isActive(S.shape)) {
        busy(false);
        toast(PE.getPreset(S.filterId) ? '찍은 그대로 필터 적용 완료' : '찍은 사진을 열었어요');
        return true;
      }
      busy(true, '얼굴 찾아 성형 적용 중…');
      return ensureFace(true).then(function (found) {
        busy(false);
        if (found) toast('찍자마자 필터·성형 적용 완료');
        else toast('얼굴을 찾지 못해 성형은 건너뛰었어요');
        return true;
      }).catch(function () { busy(false); return true; });
    });
  }

  /* ---------------- tabs & sync ---------------- */
  function setTabVisual(tab) {
    S.tab = tab;
    $$('.tab').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === tab); });
    $$('.panel').forEach(function (p) { p.classList.toggle('active', p.dataset.tab === tab); });
    if (tab === 'filter' && S.thumbsDirty) { buildFilterThumbs(); renderPresetList(); }
    drawCursor();
  }

  function onTabClick(tab) {
    if (!S.ready) return;
    if (S.drawing) return;
    ensureFullPreview();
    if (tab === 'crop') {
      if (!S.cropMode) enterCrop();
      else setTabVisual('crop');
      return;
    }
    if (S.cropMode) exitCrop(false);
    if (S.tab !== tab) setTabVisual(tab);
    if (tab === 'shape') ensureFace(false);
    requestAnimationFrame(function () { if (S.ready && !S.cropMode) render(); });
  }

  function syncAll() {
    syncAdjustUI();
    syncShapeUI();
    var p = PE.getPreset(S.filterId);
    var nameEl = $('filter-name');
    if (p) { nameEl.textContent = p.name + (S.filterStrength < 100 ? ' · ' + S.filterStrength + '%' : ''); nameEl.classList.remove('hidden'); }
    else nameEl.classList.add('hidden');
    $$('.preset', $('presets')).forEach(function (el) { el.classList.toggle('on', el.dataset.pid === S.filterId); });
    $('filter-strength').value = S.filterStrength;
    $('filter-strength-val').textContent = S.filterStrength;
    updateStrengthState();
    $('brush-size').value = S.brushSize;
    $('brush-size-val').textContent = S.brushSize;
    $('brush-strength').value = S.brushStrength;
    $('brush-strength-val').textContent = S.brushStrength;
    updateHistButtons();
  }

  /* ---------------- save ---------------- */
  function showSheet(on) {
    $('sheet').classList.toggle('hidden', !on);
    $('sheet-backdrop').classList.toggle('hidden', !on);
  }

  function fileName() {
    var d = new Date();
    function p2(n) { return n < 10 ? '0' + n : '' + n; }
    var stamp = '' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + p2(d.getHours()) + p2(d.getMinutes());
    var baseName = (S.fileName || 'photo').replace(/[^\w가-힣\-]+/g, '-').slice(0, 28);
    return baseName + '-filmroom-' + stamp + '.jpg';
  }

  function prepareSave() {
    if (!S.ready) return Promise.resolve(false);
    if (S.cropMode) { toast('자르기를 적용한 뒤 저장할 수 있어요'); return Promise.resolve(false); }
    if (shapeFastBase) { rebuildPreview(); drawCursor(); }
    busy(true, '고화질 저장 준비 중…');
    return nextFrame().then(function () {
      var canvas = PE.Editor.renderExport(S);
      return toBlob(canvas, 'image/jpeg', 0.92).then(function (blob) {
        S.exportCanvas = null;
        S.exportFile = new File([blob], fileName(), { type: 'image/jpeg' });
        if (S.exportUrl) URL.revokeObjectURL(S.exportUrl);
        S.exportUrl = URL.createObjectURL(blob);
        $('save-preview').src = S.exportUrl;
        $('save-meta').textContent = canvas.width + ' × ' + canvas.height + ' · ' + (blob.size / 1024 / 1024).toFixed(2) + 'MB · JPG';
        showSheet(true);
        return true;
      });
    }).catch(function (err) {
      console.error(err);
      toast('저장 준비에 실패했어요. 다시 시도해 주세요.');
      return false;
    }).then(function (ok) {
      busy(false);
      return ok;
    });
  }

  function downloadFile() {
    if (!S.exportUrl || !S.exportFile) return;
    var a = document.createElement('a');
    a.href = S.exportUrl;
    a.download = S.exportFile.name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { a.remove(); }, 1000);
    toast('다운로드로 보냈어요');
  }

  function shareFile() {
    if (!S.exportFile) return;
    var file = S.exportFile;
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: '필름룸' }).then(function () {
        showSheet(false);
      }).catch(function (err) {
        if (err && err.name === 'AbortError') return;
        downloadFile();
      });
    } else {
      downloadFile();
    }
  }

  /* ---------------- events ---------------- */
  function bindEvents() {
    $('btn-open').addEventListener('click', askOpen);
    $('btn-open-empty').addEventListener('click', askOpen);
    $('btn-open-empty2').addEventListener('click', askOpen);
    $('file').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) openFile(f);
    });

    $$('.tab').forEach(function (b) {
      b.addEventListener('click', function () { onTabClick(b.dataset.tab); });
    });

    $('btn-undo').addEventListener('click', undo);
    $('btn-redo').addEventListener('click', redo);
    $('btn-save').addEventListener('click', function () { prepareSave(); });

    var cmp = $('btn-compare');
    function cmpStart(e) {
      if (!S.ready) return;
      e.preventDefault();
      S.compare = true;
      cmp.classList.add('on');
      render({ fast: true });
    }
    function cmpEnd() {
      if (!S.compare) return;
      S.compare = false;
      cmp.classList.remove('on');
      render({ fast: false });
    }
    cmp.addEventListener('pointerdown', cmpStart);
    cmp.addEventListener('pointerup', cmpEnd);
    cmp.addEventListener('pointercancel', cmpEnd);
    cmp.addEventListener('pointerleave', cmpEnd);

    $('btn-auto').addEventListener('click', autoEnhance);
    $('btn-shape-reset').addEventListener('click', function () {
      if (!S.ready) return;
      S.shape = PE.Shape.defaultValues();
      syncShapeUI();
      pushHistory();
      refreshAfterShape(false);
      toast('성형을 초기화했어요');
    });
    $('btn-shape-retry').addEventListener('click', function () {
      if (!S.ready) return;
      ensureFace(true);
    });
    $('btn-shape-to-brush').addEventListener('click', function () { onTabClick('brush'); });
    $('btn-shape-preset').addEventListener('click', saveShapePresetNow);
    $('btn-camera').addEventListener('click', openCameraMode);
    $('btn-cam-empty').addEventListener('click', openCameraMode);
    $('btn-reset-adjust').addEventListener('click', function () {
      if (!S.ready) return;
      S.adj = PE.defaultAdj();
      syncAdjustUI();
      pushHistory();
      render();
      toast('보정을 초기화했어요');
    });

    $('filter-strength').addEventListener('input', function (e) {
      S.filterStrength = +e.target.value;
      $('filter-strength-val').textContent = S.filterStrength;
      var p = PE.getPreset(S.filterId);
      if (p) $('filter-name').textContent = p.name + (S.filterStrength < 100 ? ' · ' + S.filterStrength + '%' : '');
      scheduleRender(true);
    });
    $('filter-strength').addEventListener('change', function () {
      pushHistory();
      scheduleRender(false);
    });

    $('brush-size').addEventListener('input', function (e) {
      S.brushSize = +e.target.value;
      $('brush-size-val').textContent = S.brushSize;
      drawCursor();
    });
    $('brush-strength').addEventListener('input', function (e) {
      S.brushStrength = +e.target.value;
      $('brush-strength-val').textContent = S.brushStrength;
    });

    $('btn-rotate').addEventListener('click', function () {
      if (!S.draft) return;
      S.draft.geom.rot = (S.draft.geom.rot + 1) % 4;
      S.draft.box = { x: 0, y: 0, w: 1, h: 1 };
      rebuildDraftBase();
      render();
      setRatio(S.draft.ratio);
      updateRatioChips();
      updateCropFrame();
    });
    $('btn-flip').addEventListener('click', function () {
      if (!S.draft) return;
      S.draft.geom.flipH = !S.draft.geom.flipH;
      var b = S.draft.box;
      S.draft.box = { x: 1 - b.x - b.w, y: b.y, w: b.w, h: b.h };
      rebuildDraftBase();
      render();
      updateCropFrame();
    });
    $('btn-crop-apply').addEventListener('click', function () { exitCrop(true); toast('자르기를 적용했어요'); });
    $('btn-crop-cancel').addEventListener('click', function () { exitCrop(false); });

    $('zoom-badge').addEventListener('click', function () {
      if (!S.ready) return;
      resetZoom(true);
      toast('배율을 1.0x로 되돌렸어요');
    });

    $('sheet-close').addEventListener('click', function () { showSheet(false); });
    $('sheet-backdrop').addEventListener('click', function () { showSheet(false); });
    $('btn-share').addEventListener('click', shareFile);
    $('btn-download').addEventListener('click', downloadFile);

    /* canvas gestures: 1 finger = brush, 2 fingers = zoom / pan */
    stage.addEventListener('pointerdown', function (e) {
      if (S.cropMode || !S.ready) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        cancelLiveStroke();
        beginPinch();
        return;
      }
      if (pointers.size > 2) return;
      if (pinch || gestureLock) return;
      if (e.target !== view) return;
      onDrawDown(e);
    }, { passive: false });

    stage.addEventListener('pointermove', function (e) {
      if (S.cropMode) return;
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch) { updatePinch(); return; }
      if (!S.drawing) {
        if (S.tab === 'brush' && S.ready && !gestureLock) {
          S.cursor = pointFromEvent(e);
          drawCursor();
        }
        return;
      }
      onDrawMove(e);
    }, { passive: false });

    function endPointer(e) {
      pointers.delete(e.pointerId);
      if (pinch) {
        if (pointers.size < 2) {
          pinch = null;
          updateZoomBadge();
          if (pointers.size === 0) gestureLock = false;
        }
        return;
      }
      if (S.drawing) onDrawUp(e);
      if (pointers.size > 0) gestureLock = true;
      else {
        gestureLock = false;
        registerTap(e);
      }
    }
    stage.addEventListener('pointerup', function (e) {
      if (S.cropMode) return;
      endPointer(e);
    });
    stage.addEventListener('pointercancel', function (e) {
      if (S.cropMode) return;
      endPointer(e);
    });
    stage.addEventListener('pointerleave', function (e) {
      if (S.tab === 'brush' && !S.drawing && pointers.size === 0) { S.cursor = null; drawCursor(); }
    });

    var cl = $('crop-layer');
    cl.addEventListener('pointerdown', onCropDown, { passive: false });
    cl.addEventListener('pointermove', onCropMove, { passive: false });
    cl.addEventListener('pointerup', onCropUp);
    cl.addEventListener('pointercancel', onCropUp);

    /* block iOS pinch/scroll gestures on the editor */
    document.addEventListener('gesturestart', function (e) { e.preventDefault(); }, { passive: false });
    document.addEventListener('touchmove', function (e) {
      if (e.target && (e.target === view || e.target === overlay)) e.preventDefault();
    }, { passive: false });

    window.addEventListener('keydown', function (e) {
      if (!S.ready) return;
      var mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
      } else if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        prepareSave();
      }
    });

    var resizeTimer = null;
    function onResize() {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (!S.ready) return;
        render();
        if (S.cropMode) layoutCrop();
      }, 80);
    }
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', onResize);
    if (window.ResizeObserver) {
      try { new ResizeObserver(onResize).observe(stage); } catch (e) { }
    }
  }

  function askOpen() {
    var dirty = S.ready && (S.strokes.length > 0 || S.hIndex > 0);
    if (dirty && !window.confirm('지금 편집을 버리고 새 사진을 열까요?')) return;
    $('file').click();
  }

  /* ---------------- PWA ---------------- */
  function registerSW() {
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('./sw.js').catch(function (e) {
          console.warn('SW registration failed', e);
        });
      });
    }
  }

  /* ---------------- init ---------------- */
  function init() {
    buildCategoryChips();
    buildFilterThumbs();
    renderPresetList();
    buildAdjustUI();
    buildShapeUI();
    setShapePanel('idle');
    buildBrushUI();
    buildCropUI();
    if (PE.Camera && PE.Camera.init) {
      PE.Camera.init({
        capture: applyCameraShot,
        album: function () { $('file').click(); },
        confirmDiscard: function () {
          if (!hasEdits()) return true;
          return window.confirm('지금 편집을 버리고 촬영한 사진으로 넘어갈까요?');
        }
      });
    }
    bindEvents();
    registerSW();
    $('brush-tip').textContent = PE.Brush.TOOLS[0].tip;
    syncAll();
    render();
  }

  /* debug / test hooks (harmless in production) */
  window.__FILMROOM__ = {
    state: S,
    loadFile: openFile,
    loadURL: function (url) {
      return fetch(url).then(function (r) { return r.blob(); }).then(function (b) {
        return openFile(new File([b], 'test-photo.jpg', { type: b.type || 'image/jpeg' }));
      });
    },
    render: render,
    undo: undo,
    redo: redo,
    setFilter: setFilter,
    auto: autoEnhance,
    setTab: onTabClick,
    applyCrop: function () { exitCrop(true); },
    cancelCrop: function () { exitCrop(false); },
    rotate: function () { $('btn-rotate').click(); },
    setShape: function (vals) {
      var keys = PE.Shape.SLIDERS.map(function (d) { return d.key; });
      keys.forEach(function (k) { if (vals && typeof vals[k] === 'number') S.shape[k] = vals[k]; });
      syncShapeUI();
      pushHistory();
      refreshAfterShape(false);
    },
    shapeStatus: function () {
      return { state: S.faceState, points: S.face ? S.face.length : 0, values: clone(S.shape) };
    },
    shapeUI: function () {
      return {
        slidersVisible: !$('shape-sliders').classList.contains('hidden'),
        statusVisible: !$('shape-status').classList.contains('hidden'),
        errorVisible: !$('shape-error').classList.contains('hidden'),
        errorText: $('shape-error-text').textContent,
        statusText: $('shape-status-text').textContent,
        labels: PE.Shape.SLIDERS.map(function (d) { return d.label; })
      };
    },
    readyFace: function () { return ensureFace(true); },
    zoom: function () { return { z: S.zoom.z, tx: S.zoom.tx, ty: S.zoom.ty, rect: S.view.rect }; },
    setZoom: function (z, tx, ty) {
      S.zoom.z = z; S.zoom.tx = tx || 0; S.zoom.ty = ty || 0;
      clampPan(); updateZoomBadge(); render({ fast: false });
      return { z: S.zoom.z, tx: S.zoom.tx, ty: S.zoom.ty };
    },
    screenToUV: function (x, y) { return screenToUV(x, y); },
    detectCanvas: function (c) { return PE.Shape.detect(c); },
    previewBase: function () { return S.base; },
    exportCanvas: function () { return PE.Editor.renderExport(S); },
    stroke: function (tool, points, sizePct, strength) {
      if (!S.ready || !S.base) return null;
      var base = S.base;
      var stroke = { tool: tool, size: (sizePct || 24) / 200, strength: (strength || 55) / 100, points: [] };
      S.strokes.push(stroke);
      var runner = PE.Brush.createRunner(base, S.eraseBase || S.ref, {
        tool: tool, radius: Math.max(2, (sizePct || 24) / 200 * S.radiusScale), strength: (strength || 55) / 100
      });
      for (var i = 0; i < points.length; i++) {
        var bx = points[i][0] * base.width, by = points[i][1] * base.height;
        stroke.points.push(PE.Editor.baseToOriginal(S.geom, bx, by, base.width, base.height));
        runner.add(bx, by);
      }
      runner.end();
      S.thumbsDirty = true;
      pushHistory();
      render();
      return stroke.points.length;
    },
    pixel: function (u, v) {
      var base = S.base;
      var x = Math.round(u * (base.width - 1)), y = Math.round(v * (base.height - 1));
      var d = base.getContext('2d', { willReadFrequently: true }).getImageData(x, y, 1, 1).data;
      return [d[0], d[1], d[2], d[3]];
    },
    exportBlob: function () {
      var canvas = PE.Editor.renderExport(S);
      return toBlob(canvas, 'image/jpeg', 0.92).then(function (b) {
        return { size: b.size, type: b.type, width: canvas.width, height: canvas.height, blob: b };
      });
    },
    cameraState: function () { return PE.Camera ? PE.Camera.state() : null; },
    openCamera: function () { openCameraMode(); return !!(PE.Camera && PE.Camera.isOpen()); },
    closeCamera: function () { if (PE.Camera) PE.Camera.close(); },
    shapePreset: function () { return PE.ShapePreset ? PE.ShapePreset.load() : null; },
    saveShapePreset: function () { if (PE.ShapePreset) return PE.ShapePreset.save(S.shape); return null; },
    info: function () {
      return {
        ready: S.ready,
        baseW: S.base ? S.base.width : 0,
        baseH: S.base ? S.base.height : 0,
        strokes: S.strokes.length,
        history: S.history.length,
        hIndex: S.hIndex,
        filter: S.filterId,
        geom: S.geom,
        tab: S.tab,
        cropMode: S.cropMode
      };
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
