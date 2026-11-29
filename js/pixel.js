/* FILMROOM — pixel pipeline: tone, color, auto analysis */
(function () {
  'use strict';
  var PE = window.PE = window.PE || {};

  var ADJ_DEFS = [
    { key: 'exposure', label: '노출', min: -100, max: 100 },
    { key: 'brightness', label: '밝기', min: -100, max: 100 },
    { key: 'contrast', label: '대비', min: -100, max: 100 },
    { key: 'highlights', label: '하이라이트', min: -100, max: 100 },
    { key: 'shadows', label: '그림자', min: -100, max: 100 },
    { key: 'saturation', label: '채도', min: -100, max: 100 },
    { key: 'vibrance', label: '생동감', min: -100, max: 100 },
    { key: 'temperature', label: '색온도', min: -100, max: 100 },
    { key: 'tint', label: '틴트', min: -100, max: 100 },
    { key: 'sharpen', label: '선명도', min: 0, max: 100 },
    { key: 'vignette', label: '비네트', min: 0, max: 100 },
    { key: 'grain', label: '그레인', min: 0, max: 100 },
    { key: 'fade', label: '페이드', min: 0, max: 100 }
  ];
  PE.ADJ_DEFS = ADJ_DEFS;

  PE.defaultAdj = function () {
    var o = {};
    for (var i = 0; i < ADJ_DEFS.length; i++) o[ADJ_DEFS[i].key] = 0;
    return o;
  };

  PE.clamp = function (v, a, b) { return v < a ? a : (v > b ? b : v); };

  function lerpGrade(g, s) {
    if (!g) return null;
    function arr(x) {
      if (!x) return [0, 0, 0];
      return [x[0] * s, x[1] * s, x[2] * s];
    }
    return { sh: arr(g.sh), mid: arr(g.mid), hi: arr(g.hi) };
  }

  /* Build a resolution-independent pipeline object from user adjustments + preset. */
  PE.buildPipeline = function (adj, preset, strength) {
    var s = (strength == null ? 100 : strength) / 100;
    if (s < 0) s = 0; if (s > 1) s = 1;
    var e = {};
    for (var i = 0; i < ADJ_DEFS.length; i++) {
      var d = ADJ_DEFS[i];
      var v = (adj && typeof adj[d.key] === 'number') ? adj[d.key] : 0;
      if (preset && preset.adj && typeof preset.adj[d.key] === 'number') v += preset.adj[d.key] * s;
      e[d.key] = PE.clamp(v, d.min, d.max);
    }

    var expMul = Math.pow(2, e.exposure / 100 * 1.1);
    var bri = e.brightness / 100 * 40;
    var con = 1 + e.contrast / 100 * 0.8;
    var fade = e.fade / 100;
    var lift = fade * 36;
    var keep = 1 - fade * 0.10;
    var tr = 1 + e.temperature / 100 * 0.17 + e.tint / 100 * 0.05;
    var tg = 1 - e.tint / 100 * 0.12;
    var tb = 1 - e.temperature / 100 * 0.17 + e.tint / 100 * 0.05;

    var lutR = new Uint8ClampedArray(256);
    var lutG = new Uint8ClampedArray(256);
    var lutB = new Uint8ClampedArray(256);
    for (var i2 = 0; i2 < 256; i2++) {
      var x = i2 * expMul + bri;
      x = (x - 128) * con + 128;
      x = lift + x * keep;
      lutR[i2] = x * tr;
      lutG[i2] = x * tg;
      lutB[i2] = x * tb;
    }

    return {
      e: e,
      lutR: lutR, lutG: lutG, lutB: lutB,
      grade: lerpGrade(preset && preset.grade, s),
      hi: e.highlights / 100,
      sh: e.shadows / 100,
      sat: e.saturation / 100,
      vib: e.vibrance / 100,
      grain: e.grain / 100,
      vig: e.vignette / 100,
      sharpen: e.sharpen / 100,
      flat: !(e.exposure || e.brightness || e.contrast || e.highlights || e.shadows ||
        e.saturation || e.vibrance || e.temperature || e.tint || e.vignette || e.grain ||
        e.fade || (preset && preset.grade))
    };
  };

  var GRAIN_SEED = 0x5bf03635;

  /* In-place pixel processing. opts: {offX, offY, fullW, fullH} for sub-region rendering. */
  PE.processPixels = function (data, w, h, p, opts) {
    if (!p || p.flat) return;
    var lutR = p.lutR, lutG = p.lutG, lutB = p.lutB;
    var hiAmt = p.hi, shAmt = p.sh;
    var satAmt = p.sat, vibAmt = p.vib;
    var grade = p.grade;
    var vgR = grade ? grade.sh[0] : 0, vgG = grade ? grade.sh[1] : 0, vgB = grade ? grade.sh[2] : 0;
    var mgR = grade ? grade.mid[0] : 0, mgG = grade ? grade.mid[1] : 0, mgB = grade ? grade.mid[2] : 0;
    var hgR = grade ? grade.hi[0] : 0, hgG = grade ? grade.hi[1] : 0, hgB = grade ? grade.hi[2] : 0;
    var hasGrade = !!(grade && (vgR || vgG || vgB || mgR || mgG || mgB || hgR || hgG || hgB));
    var grain = p.grain * 52;
    var vig = p.vig;
    var offX = opts && opts.offX ? opts.offX : 0;
    var offY = opts && opts.offY ? opts.offY : 0;
    var fw = (opts && opts.fullW) ? opts.fullW : w;
    var fh = (opts && opts.fullH) ? opts.fullH : h;
    var ccx = fw / 2, ccy = fh / 2;
    var maxR = Math.sqrt(ccx * ccx + ccy * ccy) || 1;
    var doTone = hiAmt !== 0 || shAmt !== 0;
    var doSat = satAmt !== 0 || vibAmt !== 0;
    var doVig = vig > 0.001;
    var doGrain = grain > 0.01;

    var i = 0;
    for (var y = 0; y < h; y++) {
      var yy = y + offY;
      var dy = yy - ccy;
      var dy2 = dy * dy;
      for (var x = 0; x < w; x++, i += 4) {
        var r = lutR[data[i]], g = lutG[data[i + 1]], b = lutB[data[i + 2]];
        var lum = (r * 77 + g * 150 + b * 29) >> 8;

        if (doTone) {
          var l = lum * 0.00392157;
          var k = 1;
          if (hiAmt && l > 0.42) {
            var hw = (l - 0.42) / 0.58;
            k += hiAmt * 0.55 * hw * hw;
          }
          if (shAmt && l < 0.58) {
            var sw = (0.58 - l) / 0.58;
            k += shAmt * 0.62 * sw * sw;
          }
          r *= k; g *= k; b *= k;
          lum = (r * 77 + g * 150 + b * 29) >> 8;
        }

        if (doSat) {
          var mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
          var mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
          var sN = (mx - mn) * 0.00392157;
          var f = 1 + satAmt + vibAmt * (1 - sN) * 0.9;
          r = lum + (r - lum) * f;
          g = lum + (g - lum) * f;
          b = lum + (b - lum) * f;
        }

        if (hasGrade) {
          var gl = lum * 0.00392157;
          if (gl < 0) gl = 0; if (gl > 1) gl = 1;
          var gs = (1 - gl) * (1 - gl);          /* shadow weight */
          var gh = gl * gl * gl;                 /* highlight weight */
          var gm = 1 - gs - gh;
          if (gm < 0) gm = 0;
          r += vgR * gs + mgR * gm + hgR * gh;
          g += vgG * gs + mgG * gm + hgG * gh;
          b += vgB * gs + mgB * gm + hgB * gh;
        }

        if (doVig) {
          var dx = (x + offX) - ccx;
          var d = Math.sqrt(dx * dx + dy2) / maxR;
          var vf = 1 - vig * 0.9 * d * d;
          if (vf < 0.05) vf = 0.05;
          r *= vf; g *= vf; b *= vf;
        }

        if (doGrain) {
          var hs = (x * 374761393) ^ (y * 668265263) ^ GRAIN_SEED;
          hs = Math.imul(hs ^ (hs >>> 13), 1274126177);
          hs = hs ^ (hs >>> 16);
          var n = ((hs & 2047) / 1023.5 - 1) * grain;
          r += n; g += n; b += n;
        }

        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
      }
    }
  };

  /* Luma unsharp mask */
  PE.sharpen = function (data, w, h, amount) {
    if (amount <= 0) return;
    var n = w * h;
    var lum = new Float32Array(n);
    var i, p;
    for (p = 0, i = 0; p < n; p++, i += 4) {
      lum[p] = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
    }
    var tmp = new Float32Array(n);
    var x, y, idx, a, b;
    /* horizontal box blur r=1 */
    for (y = 0; y < h; y++) {
      var row = y * w;
      for (x = 0; x < w; x++) {
        idx = row + x;
        a = x > 0 ? lum[idx - 1] : lum[idx];
        b = x < w - 1 ? lum[idx + 1] : lum[idx];
        tmp[idx] = (a + lum[idx] * 2 + b) * 0.25;
      }
    }
    /* vertical box blur r=1 + combine */
    var amt = amount * 1.45;
    for (y = 0; y < h; y++) {
      var row2 = y * w;
      for (x = 0; x < w; x++) {
        idx = row2 + x;
        a = y > 0 ? tmp[idx - w] : tmp[idx];
        b = y < h - 1 ? tmp[idx + w] : tmp[idx];
        var blur = (a + tmp[idx] * 2 + b) * 0.25;
        var diff = (lum[idx] - blur) * amt;
        var pi = idx * 4;
        data[pi] += diff;
        data[pi + 1] += diff;
        data[pi + 2] += diff;
      }
    }
  };

  PE.applyToCanvas = function (canvas, pipeline, opts) {
    var w = canvas.width, h = canvas.height;
    if (!w || !h) return canvas;
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    var img = ctx.getImageData(0, 0, w, h);
    PE.processPixels(img.data, w, h, pipeline, opts);
    if (pipeline && pipeline.sharpen > 0) PE.sharpen(img.data, w, h, pipeline.sharpen);
    ctx.putImageData(img, 0, 0);
    return canvas;
  };

  PE.newCanvas = function (w, h) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  };

  PE.ctx = function (c, read) {
    return c.getContext('2d', read ? { willReadFrequently: true } : undefined);
  };

  /* Square cover thumbnail with a preset applied */
  PE.makeThumb = function (baseCanvas, size, preset) {
    var c = PE.newCanvas(size, size);
    var ctx = PE.ctx(c, true);
    var sw = baseCanvas.width, sh = baseCanvas.height;
    var side = Math.min(sw, sh);
    var sx = (sw - side) / 2, sy = (sh - side) * 0.42;
    ctx.drawImage(baseCanvas, sx, sy, side, side, 0, 0, size, size);
    if (preset) {
      PE.applyToCanvas(c, PE.buildPipeline(PE.defaultAdj(), preset, 100), null);
    }
    return c;
  };

  /* ---------- auto enhance ---------- */
  PE.analyze = function (baseCanvas) {
    var sw = baseCanvas.width, sh = baseCanvas.height;
    var s = Math.min(1, 240 / Math.max(sw, sh));
    var w = Math.max(8, Math.round(sw * s)), h = Math.max(8, Math.round(sh * s));
    var c = PE.newCanvas(w, h);
    var ctx = PE.ctx(c, true);
    ctx.drawImage(baseCanvas, 0, 0, w, h);
    var d = ctx.getImageData(0, 0, w, h).data;
    var hist = new Float32Array(64);
    var sumL = 0, sumR = 0, sumG = 0, sumB = 0, sumSat = 0;
    var n = w * h;
    for (var i = 0, p = 0; i < n; i++, p += 4) {
      var r = d[p], g = d[p + 1], b = d[p + 2];
      var lum = r * 0.299 + g * 0.587 + b * 0.114;
      hist[Math.min(63, lum / 4 | 0)]++;
      sumL += lum; sumR += r; sumG += g; sumB += b;
      var mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      var mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      sumSat += (mx - mn) / 255;
    }
    var meanL = sumL / n / 255;
    var meanR = sumR / n, meanG = sumG / n, meanB = sumB / n;
    var avgSat = sumSat / n;

    function pct(q) {
      var target = n * q, acc = 0;
      for (var j = 0; j < 64; j++) {
        acc += hist[j];
        if (acc >= target) return (j + 1) / 64;
      }
      return 1;
    }
    var p05 = pct(0.05), p95 = pct(0.95), p98 = pct(0.98);

    var exposure = 0, contrast = 0, highlights = 0, shadows = 0, temperature = 0, tint = 0, vibrance = 0, saturation = 0;
    if (meanL > 0.02) {
      exposure = PE.clamp(Math.log(0.47 / meanL) / Math.LN2 * 55, -24, 30);
    }
    var spread = p95 - p05;
    if (spread < 0.62) contrast = PE.clamp((0.66 - spread) * 100, 0, 20);
    else if (spread > 0.86) contrast = PE.clamp((0.86 - spread) * 60, -12, 0);

    if (p98 > 0.95) highlights = -Math.min(18, (p98 - 0.95) * 200 + 6);
    if (p05 < 0.04) shadows = Math.min(18, (0.04 - p05) * 300 + 6);

    var rb = (meanR - meanB) / 255;
    temperature = PE.clamp(-rb * 170, -12, 12);
    var gm = (meanG - (meanR + meanB) / 2) / 255;
    tint = PE.clamp(gm * 190, -10, 10);

    if (avgSat < 0.16) vibrance = 16;
    else if (avgSat < 0.24) vibrance = 10;
    else if (avgSat > 0.40) { vibrance = -4; saturation = -4; }

    function rnd(v) { return Math.round(v * 10) / 10; }
    return {
      exposure: Math.round(exposure),
      brightness: 0,
      contrast: Math.round(contrast),
      highlights: Math.round(highlights),
      shadows: Math.round(shadows),
      saturation: Math.round(saturation),
      vibrance: Math.round(vibrance),
      temperature: Math.round(temperature),
      tint: Math.round(tint),
      sharpen: 6,
      vignette: 0,
      grain: 0,
      fade: 0,
      stats: { meanL: rnd(meanL), p05: rnd(p05), p95: rnd(p95), avgSat: rnd(avgSat) }
    };
  };
})();
