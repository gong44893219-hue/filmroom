/* FILMROOM — touch retouch brushes */
(function () {
  'use strict';
  var PE = window.PE = window.PE || {};

  PE.Brush = PE.Brush || {};

  PE.Brush.TOOLS = [
    { id: 'smooth', name: '매끈', tip: '피부 결을 부드럽게 만들어요. 넓게 문지르면 더 자연스러워요.' },
    { id: 'brighten', name: '밝게', tip: '다크서클·팔자주름·목 등 어두운 부분을 밝혀요.' },
    { id: 'push', name: '밀기', tip: '턱선·볼·코를 드래그 방향으로 밀어 라인을 다듬어요.' },
    { id: 'shrink', name: '축소', tip: '볼이나 턱처럼 부피를 줄이고 싶은 곳을 문질러요.' },
    { id: 'enlarge', name: '확대', tip: '눈·입술처럼 키우고 싶은 곳을 문질러 그 부분만 크게 만들어요.' },
    { id: 'mosaic', name: '모자이크', tip: '가리고 싶은 부분(얼굴·명찰 등)을 문질러 가려요.' },
    { id: 'erase', name: '지우개', tip: '문지른 부분만 원본 사진으로 되돌려요.' }
  ];

  function smoothstep(t) {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    return t * t * (3 - 2 * t);
  }

  function boxBlurRGB(data, w, h, rad) {
    var out = new Uint8ClampedArray(data.length);
    var tmp = new Float32Array(w * h * 3);
    var i, x, y, c, row, s, xi, count = rad * 2 + 1;
    /* horizontal */
    for (y = 0; y < h; y++) {
      row = (y * w) * 4;
      for (c = 0; c < 3; c++) {
        s = 0;
        for (xi = -rad; xi <= rad; xi++) {
          var xx = xi < 0 ? 0 : (xi >= w ? w - 1 : xi);
          s += data[row + xx * 4 + c];
        }
        for (x = 0; x < w; x++) {
          tmp[(y * w + x) * 3 + c] = s / count;
          var xo = x + rad + 1; if (xo > w - 1) xo = w - 1;
          var xn = x - rad; if (xn < 0) xn = 0;
          s += data[row + xo * 4 + c] - data[row + xn * 4 + c];
        }
      }
    }
    /* vertical */
    for (x = 0; x < w; x++) {
      for (c = 0; c < 3; c++) {
        s = 0;
        for (var yi = -rad; yi <= rad; yi++) {
          var yy = yi < 0 ? 0 : (yi >= h ? h - 1 : yi);
          s += tmp[(yy * w + x) * 3 + c];
        }
        for (y = 0; y < h; y++) {
          out[(y * w + x) * 4 + c] = s / count;
          var yo = y + rad + 1; if (yo > h - 1) yo = h - 1;
          var yn = y - rad; if (yn < 0) yn = 0;
          s += tmp[(yo * w + x) * 3 + c] - tmp[(yn * w + x) * 3 + c];
        }
      }
    }
    for (i = 3; i < out.length; i += 4) out[i] = data[i];
    return out;
  }

  function bilinear(data, w, h, fx, fy, out) {
    if (fx < 0) fx = 0; if (fx > w - 1.001) fx = w - 1.001;
    if (fy < 0) fy = 0; if (fy > h - 1.001) fy = h - 1.001;
    var x0 = fx | 0, y0 = fy | 0;
    var dx = fx - x0, dy = fy - y0;
    var x1 = x0 + 1 < w ? x0 + 1 : x0;
    var y1 = y0 + 1 < h ? y0 + 1 : y0;
    var i00 = (y0 * w + x0) * 4, i10 = (y0 * w + x1) * 4;
    var i01 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4;
    var w00 = (1 - dx) * (1 - dy), w10 = dx * (1 - dy), w01 = (1 - dx) * dy, w11 = dx * dy;
    out[0] = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
    out[1] = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
    out[2] = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
    return out;
  }

  /**
   * Runner applies a single stroke segment by segment.
   * canvas: target base canvas (pixels get modified)
   * refCanvas: original aligned canvas (for the eraser)
   * opts: { tool, radius(px), strength(0..1) }
   */
  PE.Brush.createRunner = function (canvas, refCanvas, opts) {
    var tool = opts.tool;
    var R = Math.max(2, opts.radius);
    var strength = Math.max(0.02, Math.min(1, opts.strength));
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    var W = canvas.width, H = canvas.height;
    var snapCtx = null;
    var last = null;
    var samp = [0, 0, 0];

    if (tool === 'push' || tool === 'shrink' || tool === 'enlarge') {
      var snap = PE.newCanvas(W, H);
      PE.ctx(snap).drawImage(canvas, 0, 0);
      snapCtx = PE.ctx(snap, true);
    }

    function stamp(cx, cy, dx, dy) {
      if (cx + R < 0 || cy + R < 0 || cx - R > W || cy - R > H) return;

      var pad = 2;
      if (tool === 'smooth') pad = Math.min(26, Math.max(3, R * 0.32));
      else if (tool === 'push') pad = Math.ceil(Math.sqrt(dx * dx + dy * dy) * 2 + 3);
      else if (tool === 'shrink') pad = Math.ceil(R * 0.45 + 3);
      else if (tool === 'enlarge') pad = Math.ceil(R * 0.45 + 3);

      var x0 = Math.max(0, Math.floor(cx - R - pad));
      var y0 = Math.max(0, Math.floor(cy - R - pad));
      var x1 = Math.min(W, Math.ceil(cx + R + pad));
      var y1 = Math.min(H, Math.ceil(cy + R + pad));
      var w = x1 - x0, h = y1 - y0;
      if (w <= 0 || h <= 0) return;

      var img = ctx.getImageData(x0, y0, w, h);
      var d = img.data;

      if (tool === 'smooth') {
        var rad = Math.max(1, Math.round(Math.min(14, R * 0.24)));
        var blurred = boxBlurRGB(d, w, h, rad);
        var k0 = strength * 0.62;
        for (var y = 0; y < h; y++) {
          var py = y0 + y + 0.5;
          for (var x = 0; x < w; x++) {
            var px = x0 + x + 0.5;
            var ddx = px - cx, ddy = py - cy;
            var dist = Math.sqrt(ddx * ddx + ddy * ddy);
            if (dist > R) continue;
            var m = smoothstep(1 - dist / R) * k0;
            if (m <= 0.002) continue;
            var i = (y * w + x) * 4;
            d[i] = d[i] * (1 - m) + blurred[i] * m;
            d[i + 1] = d[i + 1] * (1 - m) + blurred[i + 1] * m;
            d[i + 2] = d[i + 2] * (1 - m) + blurred[i + 2] * m;
          }
        }
        ctx.putImageData(img, x0, y0);
        return;
      }

      if (tool === 'brighten') {
        var k1 = strength * 0.7;
        for (var y2 = 0; y2 < h; y2++) {
          var py2 = y0 + y2 + 0.5;
          for (var x2 = 0; x2 < w; x2++) {
            var px2 = x0 + x2 + 0.5;
            var ax = px2 - cx, ay = py2 - cy;
            var dist2 = Math.sqrt(ax * ax + ay * ay);
            if (dist2 > R) continue;
            var m2 = smoothstep(1 - dist2 / R) * k1;
            var i2 = (y2 * w + x2) * 4;
            var r = d[i2], g = d[i2 + 1], b = d[i2 + 2];
            var lum = (r * 77 + g * 150 + b * 29) >> 8;
            /* lift shadows more than highlights: tone-up */
            var lf = (255 - lum) / 255;
            var add = (255 - r) * 0.55 * m2 * (0.35 + lf * 1.1);
            d[i2] = r + add;
            d[i2 + 1] = g + add * 0.94;
            d[i2 + 2] = b + add * 0.82;
          }
        }
        ctx.putImageData(img, x0, y0);
        return;
      }

      if (tool === 'push') {
        var src = snapCtx.getImageData(x0, y0, w, h).data;
        var pushK = strength * 1.9;
        for (var y3 = 0; y3 < h; y3++) {
          var py3 = y0 + y3 + 0.5;
          for (var x3 = 0; x3 < w; x3++) {
            var px3 = x0 + x3 + 0.5;
            var bx = px3 - cx, by = py3 - cy;
            var dist3 = Math.sqrt(bx * bx + by * by);
            if (dist3 > R) continue;
            var m3 = smoothstep(1 - dist3 / R);
            if (m3 <= 0.002) continue;
            var sx = px3 - dx * pushK * m3 - x0;
            var sy = py3 - dy * pushK * m3 - y0;
            bilinear(src, w, h, sx, sy, samp);
            var i3 = (y3 * w + x3) * 4;
            d[i3] = samp[0]; d[i3 + 1] = samp[1]; d[i3 + 2] = samp[2];
          }
        }
        ctx.putImageData(img, x0, y0);
        return;
      }

      if (tool === 'shrink') {
        var srcS = snapCtx.getImageData(x0, y0, w, h).data;
        var sk = strength * 0.55;
        for (var y4 = 0; y4 < h; y4++) {
          var py4 = y0 + y4 + 0.5;
          for (var x4 = 0; x4 < w; x4++) {
            var px4 = x0 + x4 + 0.5;
            var qx = px4 - cx, qy = py4 - cy;
            var dist4 = Math.sqrt(qx * qx + qy * qy);
            if (dist4 > R) continue;
            var m4 = smoothstep(1 - dist4 / R);
            if (m4 <= 0.002) continue;
            var sc = 1 + sk * m4;
            var sx2 = cx + qx * sc - x0;
            var sy2 = cy + qy * sc - y0;
            bilinear(srcS, w, h, sx2, sy2, samp);
            var i4 = (y4 * w + x4) * 4;
            d[i4] = samp[0]; d[i4 + 1] = samp[1]; d[i4 + 2] = samp[2];
          }
        }
        ctx.putImageData(img, x0, y0);
        return;
      }

      if (tool === 'enlarge') {
        var srcE = snapCtx.getImageData(x0, y0, w, h).data;
        var ek = strength * 0.55;
        for (var y7 = 0; y7 < h; y7++) {
          var py7 = y0 + y7 + 0.5;
          for (var x7 = 0; x7 < w; x7++) {
            var px7 = x0 + x7 + 0.5;
            var rx7 = px7 - cx, ry7 = py7 - cy;
            var dist7 = Math.sqrt(rx7 * rx7 + ry7 * ry7);
            if (dist7 > R) continue;
            var m7 = smoothstep(1 - dist7 / R);
            if (m7 <= 0.002) continue;
            var ec = 1 - ek * m7;
            var sx3 = cx + rx7 * ec - x0;
            var sy3 = cy + ry7 * ec - y0;
            bilinear(srcE, w, h, sx3, sy3, samp);
            var i7 = (y7 * w + x7) * 4;
            d[i7] = samp[0]; d[i7 + 1] = samp[1]; d[i7 + 2] = samp[2];
          }
        }
        ctx.putImageData(img, x0, y0);
        return;
      }

      if (tool === 'mosaic') {
        var blk = Math.max(4, Math.round(R * 0.24));
        var cols = Math.ceil(w / blk), rows = Math.ceil(h / blk);
        var avgs = new Float32Array(cols * rows * 3);
        var counts = new Float32Array(cols * rows);
        for (var yy = 0; yy < h; yy++) {
          for (var xx = 0; xx < w; xx++) {
            var bi = ((yy / blk) | 0) * cols + ((xx / blk) | 0);
            var id = (yy * w + xx) * 4;
            avgs[bi * 3] += d[id];
            avgs[bi * 3 + 1] += d[id + 1];
            avgs[bi * 3 + 2] += d[id + 2];
            counts[bi]++;
          }
        }
        for (var y5 = 0; y5 < h; y5++) {
          var py5 = y0 + y5 + 0.5;
          for (var x5 = 0; x5 < w; x5++) {
            var px5 = x0 + x5 + 0.5;
            var mx = px5 - cx, my = py5 - cy;
            var dist5 = Math.sqrt(mx * mx + my * my);
            if (dist5 > R) continue;
            var m5 = smoothstep(1 - dist5 / R) * strength;
            if (m5 <= 0.01) continue;
            var bi2 = ((y5 / blk) | 0) * cols + ((x5 / blk) | 0);
            var cnt = counts[bi2] || 1;
            var avgR = avgs[bi2 * 3] / cnt, avgG = avgs[bi2 * 3 + 1] / cnt, avgB = avgs[bi2 * 3 + 2] / cnt;
            var i5 = (y5 * w + x5) * 4;
            d[i5] = d[i5] * (1 - m5) + avgR * m5;
            d[i5 + 1] = d[i5 + 1] * (1 - m5) + avgG * m5;
            d[i5 + 2] = d[i5 + 2] * (1 - m5) + avgB * m5;
          }
        }
        ctx.putImageData(img, x0, y0);
        return;
      }

      if (tool === 'erase') {
        if (!refCanvas) return;
        var refCtx = refCanvas.getContext('2d', { willReadFrequently: true });
        var ref = refCtx.getImageData(x0, y0, w, h).data;
        var k6 = strength;
        for (var y6 = 0; y6 < h; y6++) {
          var py6 = y0 + y6 + 0.5;
          for (var x6 = 0; x6 < w; x6++) {
            var px6 = x0 + x6 + 0.5;
            var ex = px6 - cx, ey = py6 - cy;
            var dist6 = Math.sqrt(ex * ex + ey * ey);
            if (dist6 > R) continue;
            var m6 = smoothstep(1 - dist6 / R) * k6;
            if (m6 <= 0.002) continue;
            var i6 = (y6 * w + x6) * 4;
            d[i6] = d[i6] * (1 - m6) + ref[i6] * m6;
            d[i6 + 1] = d[i6 + 1] * (1 - m6) + ref[i6 + 1] * m6;
            d[i6 + 2] = d[i6 + 2] * (1 - m6) + ref[i6 + 2] * m6;
          }
        }
        ctx.putImageData(img, x0, y0);
      }
    }

    return {
      add: function (x, y) {
        if (!last) {
          last = { x: x, y: y };
          stamp(x, y, 0, 0);
          return;
        }
        var dx = x - last.x, dy = y - last.y;
        var dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < 0.4) return;
        var steps = Math.max(1, Math.min(64, Math.ceil(dist / Math.max(1.2, R * 0.22))));
        for (var i = 1; i <= steps; i++) {
          var t = i / steps;
          stamp(last.x + dx * t, last.y + dy * t, dx / steps, dy / steps);
        }
        last = { x: x, y: y };
      },
      end: function () { snapCtx = null; }
    };
  };

  /* Replay a list of strokes (normalized coords) onto a base canvas. */
  PE.Brush.replay = function (canvas, refCanvas, strokes, project, sizeScale) {
    for (var i = 0; i < strokes.length; i++) {
      var s = strokes[i];
      var pts = project(s.points, canvas.width, canvas.height);
      if (!pts.length) continue;
      var radius = Math.max(2, s.size * sizeScale);
      var runner = PE.Brush.createRunner(canvas, refCanvas, {
        tool: s.tool, radius: radius, strength: s.strength
      });
      for (var j = 0; j < pts.length; j++) runner.add(pts[j][0], pts[j][1]);
      runner.end();
    }
  };
})();
