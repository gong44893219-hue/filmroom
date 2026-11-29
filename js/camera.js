/* FILMROOM — camera mode
 *
 * Live filtered preview on a canvas (the same 30 presets and the same pixel
 * pipeline as the editor), ratio crop, self-timer, front/back switch, and a
 * shutter that hands the shot straight to the editor with the chosen filter
 * and the saved shaping preset already applied.
 *
 * iOS Safari notes
 *  - the <video> is playsinline + muted and keeps playing while hidden at
 *    1px, so frames keep flowing into the canvas
 *  - the stream is always released with MediaStreamTrack.stop(): on close,
 *    after a shot, when the page goes away and when the app is backgrounded
 */
(function () {
  'use strict';
  var PE = window.PE = window.PE || {};
  function $(id) { return document.getElementById(id); }

  var RATIOS = [
    { id: '3:4', label: '3:4', v: 3 / 4 },
    { id: '1:1', label: '1:1', v: 1 },
    { id: '9:16', label: '9:16', v: 9 / 16 },
    { id: 'full', label: '전체', v: 0 }
  ];
  var TIMERS = [0, 3, 5];
  var TIMER_LABEL = { 0: '끔', 3: '3초', 5: '5초' };
  var SEQ_LABEL = { eyes: '눈', jaw: '턱선', cheek: '광대', nose: '코', width: '폭', mouth: '입꼬리' };

  var LS_SHAPE = 'filmroom.shapePreset';
  var LS_SHAPE_ON = 'filmroom.autoShape';
  var LS_CAM = 'filmroom.camera';

  var PREVIEW_LONG = 720;
  var PREVIEW_LONG_LOW = 520;
  var CAPTURE_LONG = 2560;

  var C = {
    open: false,
    ready: false,
    stream: null,
    video: null,
    canvas: null,
    ctx: null,
    facing: 'user',
    ratio: '3:4',
    timer: 0,
    filterId: 'none',
    strength: 100,
    autoShape: true,
    longSide: PREVIEW_LONG,
    running: false,
    frameId: null,
    rvfc: true,
    countdown: 0,
    countTimer: null,
    capturing: false,
    perf: { n: 0, sum: 0, low: false },
    thumbBase: null,
    hooks: null,
    bound: false
  };

  /* ---------------- shaping preset (localStorage) ---------------- */
  function clamp100(n) {
    n = Math.round(+n || 0);
    return n < 0 ? 0 : (n > 100 ? 100 : n);
  }

  function readShapePreset() {
    try {
      var raw = localStorage.getItem(LS_SHAPE);
      if (!raw) return null;
      var v = JSON.parse(raw);
      if (!v || typeof v !== 'object') return null;
      var out = {}, any = false;
      PE.Shape.SLIDERS.forEach(function (d) {
        out[d.key] = clamp100(v[d.key]);
        if (out[d.key] > 0) any = true;
      });
      return any ? out : null;
    } catch (e) { return null; }
  }

  function saveShapePreset(values) {
    var out = {}, any = false;
    PE.Shape.SLIDERS.forEach(function (d) {
      out[d.key] = clamp100(values && values[d.key]);
      if (out[d.key] > 0) any = true;
    });
    try { localStorage.setItem(LS_SHAPE, JSON.stringify(out)); } catch (e) { }
    if (C.open) renderShapeRow();
    return any ? out : null;
  }

  function readAutoShape() {
    try {
      var v = localStorage.getItem(LS_SHAPE_ON);
      return v === null ? true : v !== '0';
    } catch (e) { return true; }
  }

  function saveAutoShape(on) {
    C.autoShape = !!on;
    try { localStorage.setItem(LS_SHAPE_ON, C.autoShape ? '1' : '0'); } catch (e) { }
    renderShapeRow();
  }

  function readCamPrefs() {
    var p = null;
    try { p = JSON.parse(localStorage.getItem(LS_CAM) || 'null'); } catch (e) { p = null; }
    if (p && typeof p === 'object') {
      if (p.facing === 'environment' || p.facing === 'user') C.facing = p.facing;
      if (p.ratio) {
        for (var i = 0; i < RATIOS.length; i++) if (RATIOS[i].id === p.ratio) C.ratio = p.ratio;
      }
      if (TIMERS.indexOf(+p.timer) >= 0) C.timer = +p.timer;
      if (typeof p.strength === 'number') C.strength = Math.max(0, Math.min(100, Math.round(p.strength)));
      if (p.filterId === 'none' || (p.filterId && PE.getPreset(p.filterId))) C.filterId = p.filterId;
    }
    C.autoShape = readAutoShape();
  }

  function saveCamPrefs() {
    try {
      localStorage.setItem(LS_CAM, JSON.stringify({
        facing: C.facing, ratio: C.ratio, timer: C.timer,
        filterId: C.filterId, strength: C.strength
      }));
    } catch (e) { }
  }

  /* ---------------- geometry ---------------- */
  function ratioAspect() {
    for (var i = 0; i < RATIOS.length; i++) if (RATIOS[i].id === C.ratio) return RATIOS[i].v;
    return 3 / 4;
  }

  /* source rect (native video px) centre-cropped to the chosen ratio, plus the
   * output size scaled down to `maxLong` when the frame is larger */
  function fitSource(vw, vh, maxLong) {
    if (!vw || !vh) return null;
    var A = ratioAspect();
    var sw = vw, sh = vh, sx = 0, sy = 0;
    if (A) {
      if (vw / vh > A) { sh = vh; sw = vh * A; sx = (vw - sw) / 2; }
      else { sw = vw; sh = vw / A; sy = (vh - sh) / 2; }
    }
    var s = Math.min(1, maxLong / Math.max(sw, sh));
    return {
      sx: sx, sy: sy, sw: sw, sh: sh,
      w: Math.max(2, Math.round(sw * s)),
      h: Math.max(2, Math.round(sh * s))
    };
  }

  function applyTone(ctx, w, h, preset, strength) {
    var p = PE.buildPipeline(PE.defaultAdj(), preset, strength);
    if (p.flat && !(p.sharpen > 0)) return p;
    var img = ctx.getImageData(0, 0, w, h);
    PE.processPixels(img.data, w, h, p, { offX: 0, offY: 0, fullW: w, fullH: h });
    if (p.sharpen > 0) PE.sharpen(img.data, w, h, p.sharpen);
    ctx.putImageData(img, 0, 0);
    return p;
  }

  /* ---------------- stream ---------------- */
  function stopLoop() {
    C.running = false;
    if (C.frameId != null) {
      try {
        if (C.video && C.video.cancelVideoFrameCallback) C.video.cancelVideoFrameCallback(C.frameId);
        else cancelAnimationFrame(C.frameId);
      } catch (e) { }
    }
    C.frameId = null;
  }

  function stopStream() {
    stopLoop();
    if (C.stream) {
      var tracks = C.stream.getTracks();
      for (var i = 0; i < tracks.length; i++) {
        try { tracks[i].stop(); } catch (e) { }
      }
      C.stream = null;
    }
    if (C.video) {
      try { C.video.pause(); } catch (e) { }
      try { C.video.srcObject = null; } catch (e) { }
    }
    C.ready = false;
    var sh = $('cam-shutter');
    if (sh) sh.disabled = true;
  }

  function waitVideoReady(ms) {
    return new Promise(function (res) {
      var t0 = Date.now();
      (function check() {
        var v = C.video;
        if (!v) return res(false);
        if (v.readyState >= 2 && v.videoWidth) return res(true);
        if (Date.now() - t0 > (ms || 9000)) return res(false);
        setTimeout(check, 90);
      })();
    });
  }

  function showMsg(title, text, opt) {
    opt = opt || {};
    var box = $('cam-msg');
    if (!title) { box.classList.add('hidden'); return; }
    $('cam-msg-title').textContent = title;
    $('cam-msg-text').textContent = text || '';
    $('cam-msg-album').classList.toggle('hidden', opt.album === false);
    $('cam-msg-retry').classList.toggle('hidden', opt.retry === false);
    box.classList.remove('hidden');
  }

  function hideMsg() { $('cam-msg').classList.add('hidden'); }

  function camError(err) {
    var name = (err && (err.name || err.code)) || '';
    var unsupported = !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia;
    if (unsupported) {
      showMsg('카메라를 열 수 없어요',
        '이 브라우저에서는 카메라를 지원하지 않아요. 앨범에서 사진을 열면 필터와 성형을 똑같이 쓸 수 있어요.',
        { album: true, retry: false });
      return;
    }
    if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
      showMsg('카메라 권한이 꺼져 있어요',
        '아이폰은 설정 › Safari › 카메라에서 허용해 주세요. 홈 화면에 추가한 앱은 설정 › 필름룸 › 카메라에서 켤 수 있어요.',
        { album: true, retry: true });
    } else if (name === 'NotSupportedError') {
      showMsg('이 환경에서는 카메라를 쓸 수 없어요',
        '주소가 https인지 확인해 주세요. 홈 화면에 추가한 앱에서 카메라가 막혔으면 Safari로 열어 주세요. 앨범 사진도 그대로 편집할 수 있어요.',
        { album: true, retry: true });
    } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
      showMsg('카메라를 찾지 못했어요',
        '카메라가 없는 기기이거나 연결되어 있지 않아요. 앨범에서 사진을 열어 주세요.',
        { album: true, retry: true });
    } else if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
      showMsg('카메라를 쓸 수 없어요',
        '다른 앱이 카메라를 쓰고 있을 수 있어요. 그 앱을 닫고 다시 시도해 주세요. 앨범 사진도 그대로 편집할 수 있어요.',
        { album: true, retry: true });
    } else {
      showMsg('카메라를 열지 못했어요',
        '잠시 뒤 다시 시도해 주세요. 계속 안 되면 앨범에서 사진을 열어 주세요.' + (name ? ' (' + name + ')' : ''),
        { album: true, retry: true });
    }
    if (window.console) console.warn('camera failed', err);
  }

  function startStream() {
    hideMsg();
    stopStream();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      camError(null);
      return Promise.resolve(false);
    }
    var constraints = {
      audio: false,
      video: {
        facingMode: C.facing === 'user' ? 'user' : 'environment',
        width: { ideal: 1920 },
        height: { ideal: 1440 }
      }
    };
    return navigator.mediaDevices.getUserMedia(constraints).catch(function (err) {
      /* a device with one camera rejects the facingMode we asked for */
      if (err && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')) {
        return navigator.mediaDevices.getUserMedia({ audio: false, video: true });
      }
      throw err;
    }).then(function (stream) {
      if (!C.open) {
        stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) { } });
        return false;
      }
      C.stream = stream;
      var v = C.video;
      v.setAttribute('playsinline', '');
      v.setAttribute('webkit-playsinline', '');
      v.playsInline = true;
      v.muted = true;
      v.autoplay = true;
      v.srcObject = stream;
      var playing;
      try { playing = v.play(); } catch (e) { playing = Promise.resolve(); }
      return Promise.resolve(playing).catch(function () { }).then(function () {
        return waitVideoReady(9000);
      }).then(function (ok) {
        if (!ok) {
          showMsg('카메라 화면을 준비하지 못했어요',
            '잠시 뒤 다시 시도해 주세요. 앨범 사진도 그대로 편집할 수 있어요.',
            { album: true, retry: true });
          return false;
        }
        C.ready = true;
        $('cam-shutter').disabled = false;
        C.perf = { n: 0, sum: 0, low: false };
        C.longSide = PREVIEW_LONG;
        syncRatioChips();
        updateShutterState();
        startLoop();
        drawPreview();
        grabThumbBase();
        return true;
      });
    }).catch(function (err) {
      camError(err);
      return false;
    });
  }

  /* ---------------- live preview ---------------- */
  function grabThumbBase() {
    var v = C.video;
    if (!v || !v.videoWidth) return;
    var t = fitSource(v.videoWidth, v.videoHeight, 220);
    if (!t) return;
    var cv = PE.newCanvas(t.w, t.h);
    var ctx = PE.ctx(cv, true);
    if (C.facing === 'user') { ctx.translate(t.w, 0); ctx.scale(-1, 1); }
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(v, t.sx, t.sy, t.sw, t.sh, 0, 0, t.w, t.h);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    C.thumbBase = cv;
    renderFilterThumbs();
  }

  function drawPreview() {
    var v = C.video;
    if (!v || v.readyState < 2 || !v.videoWidth) return;
    var t = fitSource(v.videoWidth, v.videoHeight, C.longSide);
    if (!t) return;
    var cv = C.canvas;
    if (!cv) return;
    if (cv.width !== t.w || cv.height !== t.h) {
      cv.width = t.w; cv.height = t.h;
      C.ctx = cv.getContext('2d', { willReadFrequently: true });
    }
    var ctx = C.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, t.w, t.h);
    if (C.facing === 'user') { ctx.translate(t.w, 0); ctx.scale(-1, 1); }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(v, t.sx, t.sy, t.sw, t.sh, 0, 0, t.w, t.h);
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    var preset = PE.getPreset(C.filterId);
    if (!preset) return;
    var p = PE.buildPipeline(PE.defaultAdj(), preset, C.strength);
    if (p.flat) return;
    var t0 = (window.performance || Date).now();
    var img = ctx.getImageData(0, 0, t.w, t.h);
    PE.processPixels(img.data, t.w, t.h, p, { offX: 0, offY: 0, fullW: t.w, fullH: t.h });
    ctx.putImageData(img, 0, 0);
    trackPerf((window.performance || Date).now() - t0);
  }

  /* a slow phone drops the preview resolution once instead of stuttering */
  function trackPerf(ms) {
    var pf = C.perf;
    if (pf.low) return;
    pf.n++;
    pf.sum += ms;
    if (pf.n >= 24) {
      if (pf.sum / pf.n > 26 && C.longSide > PREVIEW_LONG_LOW) {
        C.longSide = PREVIEW_LONG_LOW;
        pf.low = true;
      }
      pf.n = 0; pf.sum = 0;
    }
  }

  function startLoop() {
    if (C.running) return;
    C.running = true;
    var v = C.video;
    var usedRVFC = false;
    function schedule() {
      if (!C.running) return;
      if (v && typeof v.requestVideoFrameCallback === 'function') {
        usedRVFC = true; C.rvfc = true;
        C.frameId = v.requestVideoFrameCallback(tick);
      } else {
        C.rvfc = false;
        C.frameId = requestAnimationFrame(tick);
      }
    }
    var last = 0;
    function tick() {
      if (!C.running) return;
      var now = (window.performance || Date).now();
      /* rVFC already paces to the camera; rAF needs a 30fps gate */
      if (usedRVFC || now - last > 30) {
        last = now;
        drawPreview();
      }
      schedule();
    }
    schedule();
  }

  /* ---------------- filters ---------------- */
  function setFilter(id) {
    C.filterId = id;
    var box = $('cam-filters');
    if (box) {
      var btns = box.querySelectorAll('.cam-filter');
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle('on', btns[i].getAttribute('data-pid') === id);
      }
    }
    updateStrengthRow();
    saveCamPrefs();
    if (C.ready) drawPreview();
  }

  function updateStrengthRow() {
    var has = !!PE.getPreset(C.filterId);
    $('cam-strength-row').classList.toggle('disabled', !has);
    $('cam-strength').disabled = !has;
    $('cam-strength').value = C.strength;
    $('cam-strength-val').textContent = C.strength;
  }

  function renderFilterThumbs() {
    var box = $('cam-filters');
    if (!box) return;
    var list = box.querySelectorAll('.cam-filter canvas');
    if (!C.thumbBase) return;
    for (var i = 0; i < list.length; i++) {
      var pid = list[i].parentNode.getAttribute('data-pid');
      var preset = pid === 'none' ? null : PE.getPreset(pid);
      var thumb = PE.makeThumb(C.thumbBase, 56, preset);
      var cc = list[i].getContext('2d');
      cc.clearRect(0, 0, 56, 56);
      cc.drawImage(thumb, 0, 0);
    }
  }

  function buildFilterRow() {
    var box = $('cam-filters');
    box.innerHTML = '';
    var items = [{ id: 'none', name: '원본' }];
    for (var i = 0; i < PE.PRESETS.length; i++) items.push(PE.PRESETS[i]);
    items.forEach(function (p) {
      var b = document.createElement('button');
      b.className = 'cam-filter' + (C.filterId === p.id ? ' on' : '');
      b.setAttribute('data-pid', p.id);
      b.setAttribute('aria-label', p.name + ' 필터');
      var c = document.createElement('canvas');
      c.width = 56; c.height = 56;
      var sp = document.createElement('span');
      sp.textContent = p.name;
      b.appendChild(c);
      b.appendChild(sp);
      b.addEventListener('click', function () {
        setFilter(p.id);
        b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
      });
      box.appendChild(b);
    });
    renderFilterThumbs();
    updateStrengthRow();
  }

  /* ---------------- ratio / timer / shape rows ---------------- */
  function buildRatioChips() {
    var box = $('cam-ratios');
    box.innerHTML = '';
    RATIOS.forEach(function (r) {
      var b = document.createElement('button');
      b.className = 'cam-chip' + (C.ratio === r.id ? ' on' : '');
      b.setAttribute('data-ratio', r.id);
      b.textContent = r.label;
      b.addEventListener('click', function () { setRatio(r.id); });
      box.appendChild(b);
    });
  }

  function syncRatioChips() {
    var list = $('cam-ratios').querySelectorAll('.cam-chip');
    for (var i = 0; i < list.length; i++) {
      list[i].classList.toggle('on', list[i].getAttribute('data-ratio') === C.ratio);
    }
  }

  function setRatio(id) {
    C.ratio = id;
    syncRatioChips();
    saveCamPrefs();
    if (C.ready) {
      /* redraw immediately so the frame + guide settle before the next tick */
      drawPreview();
      grabThumbBase();
    }
  }

  function syncTimerChip() {
    $('cam-timer').textContent = '타이머 ' + TIMER_LABEL[C.timer];
    $('cam-timer').classList.toggle('on', C.timer > 0);
  }

  function cycleTimer() {
    var i = TIMERS.indexOf(C.timer);
    C.timer = TIMERS[(i + 1) % TIMERS.length];
    syncTimerChip();
    saveCamPrefs();
    showToast('타이머 ' + (C.timer ? C.timer + '초' : '끔'));
  }

  function renderShapeRow() {
    var t = $('cam-autoshape');
    if (!t) return;
    t.setAttribute('aria-checked', C.autoShape ? 'true' : 'false');
    t.classList.toggle('on', C.autoShape);
    var preset = C.shapePreset || readShapePreset();
    C.shapePreset = preset;
    var sum = $('cam-shape-sum');
    if (!C.autoShape) { sum.textContent = '꺼짐 · 찍은 뒤 편집에서 직접 맞출 수 있어요'; return; }
    if (!preset) { sum.textContent = '성형 탭에서 수치를 맞춰 두면 찍자마자 적용돼요'; return; }
    var parts = [];
    for (var i = 0; i < PE.Shape.SLIDERS.length; i++) {
      var d = PE.Shape.SLIDERS[i];
      if (preset[d.key] > 0) parts.push(SEQ_LABEL[d.key] + ' ' + preset[d.key]);
    }
    sum.textContent = parts.join(' · ');
  }

  /* ---------------- burst / shot ---------------- */
  function updateShutterState() {
    var b = $('cam-shutter');
    if (!b) return;
    b.disabled = !C.ready || C.capturing || C.countdown > 0;
    b.classList.toggle('counting', C.countdown > 0);
  }

  function showToast(msg) {
    var t = $('cam-toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(function () { t.classList.remove('show'); }, 1700);
  }

  function startCountdown() {
    clearCountdown();
    C.countdown = C.timer;
    if (!C.countdown) { doCapture(); return; }
    tickCountdown();
  }

  function tickCountdown() {
    var box = $('cam-count');
    box.textContent = C.countdown > 0 ? String(C.countdown) : '';
    box.classList.toggle('hidden', !(C.countdown > 0));
    updateShutterState();
    if (C.countdown > 0) {
      C.countdown--;
      C.countTimer = setTimeout(tickCountdown, 1000);
    } else {
      C.countTimer = null;
      timerDone();
    }
  }

  function timerDone() {
    $('cam-count').classList.add('hidden');
    updateShutterState();
    if (!C.open || !C.ready) return;
    doCapture();
  }

  function clearCountdown() {
    if (C.countTimer) { clearTimeout(C.countTimer); C.countTimer = null; }
    C.countdown = 0;
    var box = $('cam-count');
    if (box) { box.textContent = ''; box.classList.add('hidden'); }
    updateShutterState();
  }

  function cancelCountdown() {
    if (!C.countTimer) return false;
    clearCountdown();
    showToast('타이머를 취소했어요');
    return true;
  }

  function shutter() {
    if (C.capturing) return;
    if (cancelCountdown()) return;
    if (!C.ready) {
      if ($('cam-msg').classList.contains('hidden')) {
        showMsg('카메라를 준비하는 중이에요', '잠시만 기다려 주세요.', { album: true, retry: false });
      }
      return;
    }
    if (C.hooks && C.hooks.confirmDiscard && !C.hooks.confirmDiscard()) return;
    if (C.timer > 0) startCountdown();
    else doCapture();
  }

  function flash() {
    var f = $('cam-flash');
    if (!f) return;
    f.classList.remove('go');
    void f.offsetWidth;
    f.classList.add('go');
  }

  function doCapture() {
    if (C.capturing || !C.ready) return;
    C.capturing = true;
    updateShutterState();
    flash();
    showBusy('사진 준비 중…');
    var stamp = new Date();
    setTimeout(function () { work(); }, 40);

    function work() {
      try {
        var v = C.video;
        var t = fitSource(v.videoWidth, v.videoHeight, CAPTURE_LONG);
        if (!t) throw new Error('no frame');
        var cv = PE.newCanvas(t.w, t.h);
        var ctx = PE.ctx(cv, true);
        if (C.facing === 'user') { ctx.translate(t.w, 0); ctx.scale(-1, 1); }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(v, t.sx, t.sy, t.sw, t.sh, 0, 0, t.w, t.h);
        ctx.setTransform(1, 0, 0, 1, 0, 0);

        var preset = PE.getPreset(C.filterId);
        if (preset) applyTone(ctx, cv.width, cv.height, preset, C.strength);

        var shape = C.autoShape ? readShapePreset() : null;
        var opts = {
          filterId: C.filterId,
          strength: C.strength,
          shape: shape,
          facing: C.facing,
          ratio: C.ratio,
          width: cv.width,
          height: cv.height
        };

        toBlob(cv, 'image/jpeg', 0.95).then(function (blob) {
          if (!blob) throw new Error('encode failed');
          var name = 'camera-' + stampOf(stamp) + '.jpg';
          var file = new File([blob], name, { type: 'image/jpeg' });
          cv.width = 0; cv.height = 0;
          /* release the camera before handing the shot to the editor */
          teardown();
          hideBusy();
          C.capturing = false;
          if (C.hooks && C.hooks.capture) C.hooks.capture(file, opts);
        }).catch(function (err) {
          if (window.console) console.warn('capture failed', err);
          hideBusy();
          C.capturing = false;
          updateShutterState();
          showToast('사진을 만들지 못했어요. 다시 찍어 주세요.');
        });
      } catch (err) {
        if (window.console) console.warn('capture failed', err);
        hideBusy();
        C.capturing = false;
        updateShutterState();
        showToast('사진을 만들지 못했어요. 다시 찍어 주세요.');
      }
    }
  }

  function stampOf(d) {
    function p2(n) { return n < 10 ? '0' + n : '' + n; }
    return '' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' +
      p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds());
  }

  function toBlob(canvas, type, q) {
    return new Promise(function (res, rej) {
      try {
        canvas.toBlob(function (b) { b ? res(b) : rej(new Error('toBlob failed')); }, type, q);
      } catch (e) { rej(e); }
    });
  }

  function showBusy(text) {
    $('cam-busy-text').textContent = text || '처리 중…';
    $('cam-busy').classList.remove('hidden');
  }
  function hideBusy() { $('cam-busy').classList.add('hidden'); }

  /* ---------------- open / close ---------------- */
  function teardown() {
    clearCountdown();
    stopStream();
    hideBusy();
    C.capturing = false;
    C.open = false;
    C.ready = false;
    $('camera').classList.add('hidden');
    $('camera').setAttribute('aria-hidden', 'true');
    document.body.classList.remove('cam-on');
  }

  function close() {
    if (!C.open) return;
    teardown();
    if (C.hooks && C.hooks.closed) C.hooks.closed();
  }

  function open() {
    if (C.open) return;
    C.open = true;
    C.perf = { n: 0, sum: 0, low: false };
    C.longSide = PREVIEW_LONG;
    readCamPrefs();
    $('camera').classList.remove('hidden');
    $('camera').setAttribute('aria-hidden', 'false');
    document.body.classList.add('cam-on');
    hideMsg();
    hideBusy();
    clearCountdown();
    $('cam-shutter').disabled = true;
    buildFilterRow();
    buildRatioChips();
    syncTimerChip();
    renderShapeRow();
    sweepFilterRow();
    startStream();
  }

  function sweepFilterRow() {
    var on = $('cam-filters').querySelector('.cam-filter.on');
    if (on && on.scrollIntoView) {
      try { on.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'auto' }); } catch (e) { }
    }
  }

  function flip() {
    C.facing = C.facing === 'user' ? 'environment' : 'user';
    saveCamPrefs();
    showBusy('카메라 전환 중…');
    startStream().then(function () { hideBusy(); });
  }

  /* ---------------- wiring ---------------- */
  function bind() {
    if (C.bound) return;
    C.bound = true;
    C.video = $('cam-video');
    C.canvas = $('cam-canvas');

    $('cam-close').addEventListener('click', close);
    $('cam-flip').addEventListener('click', function () {
      if (C.capturing) return;
      flip();
    });
    $('cam-timer').addEventListener('click', function () {
      if (C.capturing) return;
      cycleTimer();
    });
    $('cam-shutter').addEventListener('click', shutter);
    $('cam-count').addEventListener('click', function () { cancelCountdown(); });
    $('cam-album').addEventListener('click', function () {
      if (C.hooks && C.hooks.album) { close(); C.hooks.album(); }
    });
    $('cam-msg-album').addEventListener('click', function () {
      if (C.hooks && C.hooks.album) { close(); C.hooks.album(); }
    });
    $('cam-msg-retry').addEventListener('click', function () {
      if (C.capturing) return;
      showBusy('카메라 다시 켜는 중…');
      startStream().then(function () { hideBusy(); });
    });
    $('cam-autoshape').addEventListener('click', function () {
      saveAutoShape(!C.autoShape);
      if (!C.shapePreset) renderShapeRow();
    });
    $('cam-strength').addEventListener('input', function (e) {
      C.strength = +e.target.value;
      $('cam-strength-val').textContent = C.strength;
      if (C.ready) drawPreview();
    });
    $('cam-strength').addEventListener('change', function () {
      saveCamPrefs();
    });

    /* leaving the page or backgrounding the app releases the camera */
    window.addEventListener('pagehide', function () { stopStream(); });
    window.addEventListener('pageshow', function (e) {
      if (C.open && !C.stream && (e.persisted || document.visibilityState === 'visible')) startStream();
    });
    document.addEventListener('visibilitychange', function () {
      if (!C.open) return;
      if (document.visibilityState === 'hidden') {
        stopStream();
        clearCountdown();
      } else if (!C.stream) {
        startStream();
      }
    });
    window.addEventListener('orientationchange', function () {
      if (!C.open || !C.ready) return;
      setTimeout(function () { if (C.ready) { drawPreview(); grabThumbBase(); } }, 260);
    });
  }

  PE.ShapePreset = {
    load: readShapePreset,
    save: saveShapePreset,
    isAuto: function () { return readAutoShape(); },
    setAuto: saveAutoShape,
    summary: function (values) {
      var s = values || readShapePreset();
      if (!s) return '';
      var parts = [];
      for (var i = 0; i < PE.Shape.SLIDERS.length; i++) {
        var d = PE.Shape.SLIDERS[i];
        if (s[d.key] > 0) parts.push(SEQ_LABEL[d.key] + ' ' + s[d.key]);
      }
      return parts.join(' · ');
    }
  };

  PE.Camera = {
    init: function (hooks) {
      C.hooks = hooks || null;
      bind();
    },
    open: open,
    close: close,
    isOpen: function () { return C.open; },
    state: function () {
      return {
        open: C.open,
        ready: C.ready,
        facing: C.facing,
        ratio: C.ratio,
        timer: C.timer,
        filterId: C.filterId,
        strength: C.strength,
        autoShape: C.autoShape,
        shape: C.shapePreset,
        longSide: C.longSide,
        videoW: C.video ? C.video.videoWidth : 0,
        videoH: C.video ? C.video.videoHeight : 0,
        canvasW: C.canvas ? C.canvas.width : 0,
        canvasH: C.canvas ? C.canvas.height : 0,
        tracks: C.stream ? C.stream.getTracks().map(function (t) {
          return { kind: t.kind, state: t.readyState, label: t.label };
        }) : [],
        countdown: C.countdown
      };
    },
    setFilter: setFilter,
    setRatio: setRatio,
    cycleTimer: function () { cycleTimer(); },
    shoot: shutter,
    cancelCountdown: cancelCountdown,
    refreshShape: function () { C.shapePreset = readShapePreset(); renderShapeRow(); },
    draw: drawPreview
  };

  if (document.getElementById('camera')) bind();
})();
