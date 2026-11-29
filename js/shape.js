/* FILMROOM — auto face shaping
 * MediaPipe Face Landmarker (CDN, lazy) + resolution-independent mesh warp.
 *
 * Warp field is computed in "base height" units, so the exact same field is
 * applied to the preview canvas (≤1600px) and to the 2560px export render.
 */
(function () {
  'use strict';
  var PE = window.PE = window.PE || {};

  var VER = '0.10.14';
  var BUNDLE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + VER + '/vision_bundle.mjs';
  var WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + VER + '/wasm';
  var MODEL_LOCAL = './models/face_landmarker.task';
  var MODEL_CDN = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
  var LOAD_TIMEOUT = 30000;

  var SLIDERS = [
    { key: 'eyes', label: '눈 크기' },
    { key: 'jaw', label: '턱선 V라인' },
    { key: 'cheek', label: '광대/볼살' },
    { key: 'nose', label: '콧볼/코 폭' },
    { key: 'width', label: '얼굴 폭' },
    { key: 'mouth', label: '입꼬리/입 크기' }
  ];

  function defaultValues() {
    var o = {};
    for (var i = 0; i < SLIDERS.length; i++) o[SLIDERS[i].key] = 0;
    return o;
  }

  function active(values) {
    if (!values) return false;
    for (var i = 0; i < SLIDERS.length; i++) if (values[SLIDERS[i].key] > 0) return true;
    return false;
  }

  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
  function smoothstep(t) { t = clamp01(t); return t * t * (3 - 2 * t); }

  /* ---------------- landmark detection (lazy) ---------------- */
  var loader = { promise: null, landmarker: null };

  function timeout(promise, ms, err) {
    return new Promise(function (res, rej) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        rej(err || new Error('timeout'));
      }, ms);
      promise.then(function (v) {
        if (done) return;
        done = true; clearTimeout(timer); res(v);
      }, function (e) {
        if (done) return;
        done = true; clearTimeout(timer); rej(e);
      });
    });
  }

  function load() {
    if (loader.landmarker) return Promise.resolve(loader.landmarker);
    if (loader.promise) return loader.promise;
    loader.promise = timeout((async function () {
      var mp = await import(/* webpackIgnore: true */ BUNDLE);
      if (!mp || !mp.FaceLandmarker) throw new Error('mediapipe module missing');
      var fileset = await mp.FilesetResolver.forVisionTasks(WASM);
      var opts = {
        baseOptions: { modelAssetPath: MODEL_LOCAL, delegate: 'CPU' },
        runningMode: 'IMAGE',
        numFaces: 1,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: false
      };
      var lm;
      try {
        lm = await mp.FaceLandmarker.createFromOptions(fileset, opts);
      } catch (e) {
        /* bundled model unavailable → try the official CDN copy */
        opts.baseOptions.modelAssetPath = MODEL_CDN;
        lm = await mp.FaceLandmarker.createFromOptions(fileset, opts);
      }
      loader.landmarker = lm;
      return lm;
    })(), LOAD_TIMEOUT, new Error('mediapipe load timeout'))
      .catch(function (e) {
        loader.promise = null;
        throw e;
      });
    return loader.promise;
  }

  /* canvas: any canvas holding the photo (already at working resolution).
   * returns: array of [u,v] normalized to that canvas, or null when no face. */
  function detect(canvas) {
    return load().then(function (lm) {
      var maxSide = 1024;
      var s = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
      var w = Math.max(16, Math.round(canvas.width * s));
      var h = Math.max(16, Math.round(canvas.height * s));
      var small = PE.newCanvas(w, h);
      PE.ctx(small).drawImage(canvas, 0, 0, w, h);
      var res = lm.detect(small);
      small.width = 0; small.height = 0;
      if (!res || !res.faceLandmarks || !res.faceLandmarks.length) return null;
      var pts = res.faceLandmarks[0];
      if (!pts || pts.length < 468) return null;
      var out = new Array(pts.length);
      for (var i = 0; i < pts.length; i++) out[i] = [pts[i].x, pts[i].y];
      return out;
    });
  }

  /* ---------------- face metrics ---------------- */
  var EYE_L = [33, 133, 159, 145];
  var EYE_R = [263, 362, 386, 374];
  var NOSE = [48, 98, 327, 278];
  /* contour chains, ordered along the face outline */
  var JAW_CHAIN = [132, 58, 172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397, 288, 361];
  var CHEEK_L = [116, 118, 101, 50, 36];
  var CHEEK_R = [345, 347, 330, 280, 266];

  function metrics(pts, H) {
    function P(i) { var p = pts[i] || pts[0]; return { x: p[0] / H, y: p[1] / H }; }
    function mean(list) {
      var x = 0, y = 0;
      for (var i = 0; i < list.length; i++) { var p = P(list[i]); x += p.x; y += p.y; }
      return { x: x / list.length, y: y / list.length };
    }
    function mid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
    function dist(a, b) { var dx = a.x - b.x, dy = a.y - b.y; return Math.sqrt(dx * dx + dy * dy); }

    var chin = P(152), brow = P(10);
    var faceH = Math.max(0.05, dist(brow, chin));
    var vx = (chin.x - brow.x) / faceH, vy = (chin.y - brow.y) / faceH;
    var hx = vy, hy = -vx;                        /* face horizontal axis */
    var earL = P(234), earR = P(454);
    var faceW = Math.max(0.05, dist(earL, earR));
    var faceC = { x: (earL.x + earR.x) / 2, y: brow.y + faceH * 0.46 };
    var noseA = P(98), noseB = P(327);
    var noseC = mid(noseA, noseB);
    var noseHalfW = Math.max(0.004, dist(noseA, noseB) * 0.5);
    var mouthL = P(61), mouthR = P(291);
    var mouthC = mid(P(13), P(14));
    var mouthHalfW = Math.max(0.004, dist(mouthL, mouthR) * 0.5);

    return {
      chin: chin, brow: brow, faceH: faceH, faceW: faceW,
      hAxis: { x: hx, y: hy }, vAxis: { x: vx, y: vy },
      faceC: faceC,
      eyes: [
        { c: mean(EYE_L), r: Math.max(0.006, dist(P(33), P(133)) * 0.5) },
        { c: mean(EYE_R), r: Math.max(0.006, dist(P(263), P(362)) * 0.5) }
      ],
      noseC: noseC, noseHalfW: noseHalfW, nosePts: NOSE.map(P),
      mouthC: mouthC, mouthHalfW: mouthHalfW, mouthL: mouthL, mouthR: mouthR,
      jaw: JAW_CHAIN.map(P),
      cheekL: CHEEK_L.map(P),
      cheekR: CHEEK_R.map(P),
      P: P
    };
  }

  /* ---------------- warp field ---------------- */
  /* A field is a grid of displacements in base-height units (1 = image height).
   * Three primitives are blended per grid node:
   *   push  — local translation, radial falloff around a point
   *   scale — local magnification around a point (x/y separately)
   *   curve — translation along the face's horizontal axis, applied inside a
   *           soft band around a landmark polyline (smooth, no scalloping)   */
  function buildField(pts, W, H, values) {
    var M = metrics(pts, H);
    var aw = W / H;
    var gh = 160;
    var gw = Math.max(8, Math.round(gh * aw));
    var total = gw * gh;
    if (total > 60000) {
      var kk = Math.sqrt(60000 / total);
      gh = Math.max(48, Math.round(gh * kk));
      gw = Math.max(8, Math.round(gh * aw));
    }

    var t = {
      eyes: clamp01((values.eyes || 0) / 100),
      jaw: clamp01((values.jaw || 0) / 100),
      cheek: clamp01((values.cheek || 0) / 100),
      nose: clamp01((values.nose || 0) / 100),
      width: clamp01((values.width || 0) / 100),
      mouth: clamp01((values.mouth || 0) / 100)
    };

    var fw = M.faceW, fh = M.faceH;
    var pushes = [], scales = [], curves = [];
    var i, p, sgn, frac, amt;

    /* 1. eyes — round magnification around each eye centre */
    if (t.eyes > 0) {
      for (i = 0; i < 2; i++) {
        var e = M.eyes[i];
        scales.push({
          x: e.c.x, y: e.c.y,
          rx: e.r * 2.35, ry: e.r * 2.05,
          kx: 0.28 * t.eyes, ky: 0.20 * t.eyes
        });
      }
    }

    /* 2. jaw line — slim band along the lower face contour */
    if (t.jaw > 0) {
      curves.push({
        pts: M.jaw,
        r: fw * 0.205,
        amount: 0.085 * fw * t.jaw,
        taper: true,
        sign: 0
      });
    }

    /* 3. cheekbone / cheek fat */
    if (t.cheek > 0) {
      curves.push({ pts: M.cheekL, r: fw * 0.20, amount: 0.066 * fw * t.cheek, taper: false, sign: -1 });
      curves.push({ pts: M.cheekR, r: fw * 0.20, amount: 0.066 * fw * t.cheek, taper: false, sign: 1 });
    }

    /* 4. nose — gather the nose wings toward the nose centre */
    if (t.nose > 0) {
      var nR = { rx: M.noseHalfW * 1.35, ry: M.noseHalfW * 1.25 };
      for (i = 0; i < M.nosePts.length; i++) {
        p = M.nosePts[i];
        var nx = M.noseC.x - p.x, ny = M.noseC.y - p.y;
        var nl = Math.sqrt(nx * nx + ny * ny) || 1;
        amt = 0.46 * M.noseHalfW * t.nose;
        pushes.push({ x: p.x, y: p.y, rx: nR.rx, ry: nR.ry, dx: nx / nl * amt, dy: ny / nl * amt * 0.5 });
      }
      scales.push({
        x: M.noseC.x, y: M.noseC.y,
        rx: M.noseHalfW * 1.85, ry: M.noseHalfW * 1.55,
        kx: 0.14 * t.nose, ky: 0.03 * t.nose
      });
    }

    /* 5. face width — gentle whole-face horizontal narrowing */
    if (t.width > 0) {
      scales.push({
        x: M.faceC.x, y: M.faceC.y,
        rx: fw * 0.62, ry: fh * 0.40,
        kx: -0.105 * t.width, ky: 0.005 * t.width
      });
    }

    /* 6. mouth — widen at the corners and lift them slightly */
    if (t.mouth > 0) {
      var mR = { rx: M.mouthHalfW * 1.15, ry: M.mouthHalfW * 0.95 };
      var corners = [M.mouthL, M.mouthR];
      for (i = 0; i < 2; i++) {
        p = corners[i];
        var sideM = (p.x - M.mouthC.x) * M.hAxis.x + (p.y - M.mouthC.y) * M.hAxis.y;
        sgn = sideM < 0 ? -1 : 1;
        var wide = 0.32 * M.mouthHalfW * t.mouth;
        var lift = 0.18 * M.mouthHalfW * t.mouth;
        pushes.push({
          x: p.x, y: p.y, rx: mR.rx, ry: mR.ry,
          dx: sgn * M.hAxis.x * wide, dy: sgn * M.hAxis.y * wide + M.vAxis.y * lift
        });
      }
    }

    /* pre-split curves into segments */
    for (i = 0; i < curves.length; i++) {
      var c = curves[i], segs = [];
      for (var j = 1; j < c.pts.length; j++) {
        segs.push([c.pts[j - 1].x, c.pts[j - 1].y, c.pts[j].x - c.pts[j - 1].x, c.pts[j].y - c.pts[j - 1].y]);
      }
      c.segs = segs;
      c.d2 = c.r * c.r;
      c.amount2 = c.amount;
    }

    var dxf = new Float32Array(gw * gh);
    var dyf = new Float32Array(gw * gh);
    var any = false;
    var bx0 = 1e9, by0 = 1e9, bx1 = -1e9, by1 = -1e9;

    function grow(x, y, rx, ry) {
      if (x - rx < bx0) bx0 = x - rx;
      if (y - ry < by0) by0 = y - ry;
      if (x + rx > bx1) bx1 = x + rx;
      if (y + ry > by1) by1 = y + ry;
    }
    for (i = 0; i < pushes.length; i++) grow(pushes[i].x, pushes[i].y, pushes[i].rx, pushes[i].ry);
    for (i = 0; i < scales.length; i++) grow(scales[i].x, scales[i].y, scales[i].rx, scales[i].ry);
    for (i = 0; i < curves.length; i++) {
      for (var q = 0; q < curves[i].pts.length; q++) grow(curves[i].pts[q].x, curves[i].pts[q].y, curves[i].r, curves[i].r);
    }
    if (bx1 < bx0) { bx0 = 0; by0 = 0; bx1 = aw; by1 = 1; }

    var hx = M.hAxis.x, hy = M.hAxis.y;
    var halfW = fw * 0.5;

    for (var gj = 0; gj < gh; gj++) {
      var Y = (gj + 0.5) / gh;
      for (var gi = 0; gi < gw; gi++) {
        var X = (gi + 0.5) / gw * aw;
        var dX = 0, dY = 0, ws = 0;

        for (var n = 0; n < pushes.length; n++) {
          var o = pushes[n];
          var ux = (X - o.x) / o.rx, uy = (Y - o.y) / o.ry;
          var d = ux * ux + uy * uy;
          if (d >= 1) continue;
          var w = smoothstep(1 - Math.sqrt(d));
          dX += w * o.dx; dY += w * o.dy; ws += w;
        }
        for (n = 0; n < scales.length; n++) {
          var sc = scales[n];
          var vx2 = (X - sc.x) / sc.rx, vy2 = (Y - sc.y) / sc.ry;
          var d2 = vx2 * vx2 + vy2 * vy2;
          if (d2 >= 1) continue;
          var w2 = smoothstep(1 - Math.sqrt(d2));
          dX += w2 * (-(X - sc.x) * sc.kx);
          dY += w2 * (-(Y - sc.y) * sc.ky);
          ws += w2;
        }
        for (n = 0; n < curves.length; n++) {
          var cv = curves[n];
          if (X < bx0 - cv.r || X > bx1 + cv.r) continue;
          var best = cv.d2, qx = 0, qy = 0;
          for (var s = 0; s < cv.segs.length; s++) {
            var sg = cv.segs[s];
            var px = X - sg[0], py = Y - sg[1];
            var len2 = sg[2] * sg[2] + sg[3] * sg[3] || 1;
            var tt = (px * sg[2] + py * sg[3]) / len2;
            if (tt < 0) tt = 0; else if (tt > 1) tt = 1;
            var cx = sg[0] + sg[2] * tt, cy = sg[1] + sg[3] * tt;
            var ddx = X - cx, ddy = Y - cy;
            var dd = ddx * ddx + ddy * ddy;
            if (dd < best) { best = dd; qx = cx; qy = cy; }
          }
          if (best >= cv.d2) continue;
          var wc = smoothstep(1 - Math.sqrt(best) / cv.r);
          var sideC = (qx - M.faceC.x) * hx + (qy - M.faceC.y) * hy;
          var sg2 = cv.sign;
          if (!sg2) sg2 = sideC < 0 ? -1 : 1;
          var taper = 1;
          if (cv.taper) {
            frac = Math.min(1, Math.abs(sideC) / halfW);
            taper = 0.22 + 0.78 * frac;
          }
          var a = cv.amount2 * taper;
          dX += wc * sg2 * hx * a;
          dY += wc * sg2 * hy * a;
          ws += wc;
        }

        if (ws > 0) {
          var norm = ws > 1 ? 1 / ws : 1;
          dX *= norm; dY *= norm;
          if (dX * dX + dY * dY > 1e-9) any = true;
        }
        var idx = gj * gw + gi;
        dxf[idx] = dX; dyf[idx] = dY;
      }
    }

    return { gw: gw, gh: gh, aw: aw, dx: dxf, dy: dyf, active: any, bbox: { x0: bx0, y0: by0, x1: bx1, y1: by1 } };
  }

  /* Apply the field to a canvas → returns a NEW canvas (source untouched). */
  function warp(canvas, pts, values) {
    if (!pts || !active(values)) return canvas;
    var W = canvas.width, H = canvas.height;
    if (W < 4 || H < 4) return canvas;
    var f = buildField(pts, W, H, values);
    if (!f.active) return canvas;

    var sctx = canvas.getContext('2d', { willReadFrequently: true });
    var src = sctx.getImageData(0, 0, W, H).data;

    /* only the region the warp can touch is recomputed; the rest is copied */
    var maxD = 0;
    for (var q = 0; q < f.dx.length; q++) {
      var mm = f.dx[q] * f.dx[q] + f.dy[q] * f.dy[q];
      if (mm > maxD) maxD = mm;
    }
    maxD = Math.sqrt(maxD) * H + 2;
    var rx0 = Math.max(0, Math.floor(f.bbox.x0 * H - maxD));
    var ry0 = Math.max(0, Math.floor(f.bbox.y0 * H - maxD));
    var rx1 = Math.min(W, Math.ceil(f.bbox.x1 * H + maxD));
    var ry1 = Math.min(H, Math.ceil(f.bbox.y1 * H + maxD));
    var rw = Math.max(1, rx1 - rx0), rh = Math.max(1, ry1 - ry0);

    var out = PE.newCanvas(W, H);
    var octx = out.getContext('2d', { willReadFrequently: true });
    octx.drawImage(canvas, 0, 0);
    var img = octx.getImageData(rx0, ry0, rw, rh);
    var dst = img.data;

    var gw = f.gw, gh = f.gh, dxf = f.dx, dyf = f.dy;
    var maxX = W - 1.001, maxY = H - 1.001;
    var X, Y, dX, dY, sx, sy, x0, y0, fx, fy, x1, y1;
    var w00, w10, w01, w11, i00, i10, i01, i11, o;
    var srcD = src, dstD = dst;

    for (var yy = 0; yy < rh; yy++) {
      var y = ry0 + yy;
      var gy = (y + 0.5) / H * gh - 0.5;
      if (gy < 0) gy = 0; else if (gy > gh - 1) gy = gh - 1;
      var gj0 = gy | 0; if (gj0 >= gh - 1) gj0 = gh - 1 > 0 ? gh - 2 : 0;
      var fgy = gy - gj0;
      var rowA = gj0 * gw, rowB = rowA + gw;
      Y = (y + 0.5) / H;

      for (var xx = 0; xx < rw; xx++) {
        var x = rx0 + xx;
        var gx = (x + 0.5) / W * gw - 0.5;
        if (gx < 0) gx = 0; else if (gx > gw - 1) gx = gw - 1;
        var gi0 = gx | 0; if (gi0 >= gw - 1) gi0 = gw - 1 > 0 ? gw - 2 : 0;
        var fgx = gx - gi0;
        var a0 = rowA + gi0, a1 = a0 + 1, b0 = rowB + gi0, b1 = b0 + 1;
        dX = (dxf[a0] * (1 - fgx) + dxf[a1] * fgx) * (1 - fgy) + (dxf[b0] * (1 - fgx) + dxf[b1] * fgx) * fgy;
        dY = (dyf[a0] * (1 - fgx) + dyf[a1] * fgx) * (1 - fgy) + (dyf[b0] * (1 - fgx) + dyf[b1] * fgx) * fgy;

        X = (x + 0.5) / H;
        sx = (X + dX) * H - 0.5;
        sy = (Y + dY) * H - 0.5;
        if (sx < 0) sx = 0; else if (sx > maxX) sx = maxX;
        if (sy < 0) sy = 0; else if (sy > maxY) sy = maxY;

        x0 = sx | 0; y0 = sy | 0;
        fx = sx - x0; fy = sy - y0;
        x1 = x0 + 1 < W ? x0 + 1 : x0;
        y1 = y0 + 1 < H ? y0 + 1 : y0;
        i00 = (y0 * W + x0) * 4; i10 = (y0 * W + x1) * 4;
        i01 = (y1 * W + x0) * 4; i11 = (y1 * W + x1) * 4;
        w00 = (1 - fx) * (1 - fy); w10 = fx * (1 - fy); w01 = (1 - fx) * fy; w11 = fx * fy;

        o = (yy * rw + xx) * 4;
        dstD[o] = srcD[i00] * w00 + srcD[i10] * w10 + srcD[i01] * w01 + srcD[i11] * w11;
        dstD[o + 1] = srcD[i00 + 1] * w00 + srcD[i10 + 1] * w10 + srcD[i01 + 1] * w01 + srcD[i11 + 1] * w11;
        dstD[o + 2] = srcD[i00 + 2] * w00 + srcD[i10 + 2] * w10 + srcD[i01 + 2] * w01 + srcD[i11 + 2] * w11;
        dstD[o + 3] = srcD[i00 + 3] * w00 + srcD[i10 + 3] * w10 + srcD[i01 + 3] * w01 + srcD[i11 + 3] * w11;
      }
    }

    octx.putImageData(img, rx0, ry0);
    return out;
  }

  PE.Shape = {
    SLIDERS: SLIDERS,
    defaultValues: defaultValues,
    isActive: active,
    load: load,
    detect: detect,
    buildField: buildField,
    warp: warp,
    metrics: metrics,
    isLoaded: function () { return !!loader.landmarker; }
  };
})();
