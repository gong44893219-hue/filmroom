/* FILMROOM — image model, geometry, shaping and export rendering
 *
 * Render order (kept in one place so preview and export never diverge):
 *   1) geometry   rotate → flip → crop → downscale
 *   2) shaping    auto face warp (PE.Shape) on the geometry canvas
 *   3) retouch    manual brush strokes replayed on top of the shaped canvas
 *   4) tone/filter applied by the caller (PE.applyToCanvas / processPixels)
 */
(function () {
  'use strict';
  var PE = window.PE = window.PE || {};

  var PREVIEW_MAX = 1600;
  var EXPORT_MAX = 2560;

  PE.Editor = { PREVIEW_MAX: PREVIEW_MAX, EXPORT_MAX: EXPORT_MAX };

  var tokenSeq = 0;

  PE.Editor.makeFullCanvas = function (img, maxLong) {
    var iw = img.width || img.naturalWidth;
    var ih = img.height || img.naturalHeight;
    var s = Math.min(1, maxLong / Math.max(iw, ih));
    var c = PE.newCanvas(Math.round(iw * s), Math.round(ih * s));
    c.__frToken = ++tokenSeq;
    var ctx = PE.ctx(c);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  };

  /* original normalized (u,v) -> rotated & flipped normalized */
  function toRotated(geom, u, v) {
    var x = u, y = v, t;
    switch (geom.rot & 3) {
      case 1: t = x; x = 1 - y; y = t; break;
      case 2: x = 1 - x; y = 1 - y; break;
      case 3: t = x; x = y; y = 1 - t; break;
    }
    if (geom.flipH) x = 1 - x;
    return [x, y];
  }
  PE.Editor.toRotated = toRotated;

  PE.Editor.toOriginal = function (geom, x, y) {
    if (geom.flipH) x = 1 - x;
    switch (geom.rot & 3) {
      case 1: return [y, 1 - x];
      case 2: return [1 - x, 1 - y];
      case 3: return [1 - y, x];
    }
    return [x, y];
  };

  PE.Editor.rotatedSize = function (full, geom) {
    return (geom.rot & 1) ? { w: full.height, h: full.width } : { w: full.width, h: full.height };
  };

  /* ---- layer 1: geometry canvas (cached: crop/rotate redraws are costly) ---- */
  var geoTok = 0;
  PE.Editor.buildGeometry = function (full, geom, maxLong) {
    var rs = PE.Editor.rotatedSize(full, geom);
    var rot = PE.newCanvas(rs.w, rs.h);
    var rc = PE.ctx(rot);
    rc.translate(rs.w / 2, rs.h / 2);
    rc.rotate((geom.rot & 3) * Math.PI / 2);
    if (geom.flipH) rc.scale(-1, 1);
    rc.drawImage(full, -full.width / 2, -full.height / 2);

    var crop = geom.crop || { x: 0, y: 0, w: 1, h: 1 };
    var cw0 = Math.max(1, crop.w * rs.w), ch0 = Math.max(1, crop.h * rs.h);
    var cx = Math.min(Math.max(0, Math.round(crop.x * rs.w)), rs.w - 1);
    var cy = Math.min(Math.max(0, Math.round(crop.y * rs.h)), rs.h - 1);
    var cw = Math.min(Math.round(cw0), rs.w - cx);
    var ch = Math.min(Math.round(ch0), rs.h - cy);
    if (cw < 1) cw = 1; if (ch < 1) ch = 1;

    var scale = Math.min(1, maxLong / Math.max(cw, ch));
    var bw = Math.max(1, Math.round(cw * scale));
    var bh = Math.max(1, Math.round(ch * scale));

    var base = PE.newCanvas(bw, bh);
    var bctx = PE.ctx(base);
    bctx.imageSmoothingEnabled = true;
    bctx.imageSmoothingQuality = 'high';
    bctx.drawImage(rot, cx, cy, cw, ch, 0, 0, bw, bh);
    rot.width = 0; rot.height = 0;

    var project = function (points, W, H) {
      var out = [];
      for (var i = 0; i < points.length; i++) {
        var rp = toRotated(geom, points[i][0], points[i][1]);
        out.push([(rp[0] - crop.x) / crop.w * W, (rp[1] - crop.y) / crop.h * H]);
      }
      return out;
    };

    return {
      canvas: base,
      width: bw, height: bh,
      scale: scale,
      /* stroke radius = s.size * full.width (px) * (base px per rotated px) */
      radiusScale: full.width * (bw / cw),
      project: project,
      cropPx: { w: cw, h: ch, full: rs }
    };
  };

  var geoCache = { key: null, layer: null, tok: 0 };
  function geometryLayer(full, geom, maxLong) {
    var tok = full.__frToken || 0;
    var key = maxLong + '|' + tok + '|' + (geom.rot & 3) + '|' + (geom.flipH ? 1 : 0) + '|' +
      [full.width, full.height, geom.crop.x, geom.crop.y, geom.crop.w, geom.crop.h].map(function (n) {
        return Math.round(n * 100000) / 100000;
      }).join(',');
    if (geoCache.key === key) return geoCache.layer;
    var layer = PE.Editor.buildGeometry(full, geom, maxLong);
    geoCache = { key: key, layer: layer, tok: ++geoTok };
    return layer;
  }

  /* ---- layers 1-3: geometry → shaping → strokes ---- */
  /* shape: { face: [[u,v],...] in original-image coords, values: {eyes,jaw,...} } */
  PE.Editor.buildBase = function (full, geom, maxLong, strokes, wantRef, shape) {
    var g = geometryLayer(full, geom, maxLong);
    var source = g.canvas;
    var shaped = source;

    if (shape && shape.face && shape.face.length >= 468 && PE.Shape &&
        PE.Shape.isActive(shape.values)) {
      var pts = g.project(shape.face, g.width, g.height);
      try {
        shaped = PE.Shape.warp(source, pts, shape.values);
      } catch (e) {
        if (window.console) console.warn('shape warp failed', e);
        shaped = source;
      }
    }

    var base = PE.newCanvas(g.width, g.height);
    PE.ctx(base).drawImage(shaped, 0, 0);

    var erase = null;
    if (strokes && strokes.length) {
      erase = PE.newCanvas(g.width, g.height);
      PE.ctx(erase).drawImage(shaped, 0, 0);
      PE.Brush.replay(base, erase, strokes, g.project, g.radiusScale);
    }

    var ref = null;
    if (wantRef) {
      ref = PE.newCanvas(g.width, g.height);
      PE.ctx(ref).drawImage(source, 0, 0);
    }

    return {
      base: base, ref: ref, erase: erase,
      scale: g.scale,
      width: g.width, height: g.height,
      radiusScale: g.radiusScale,
      project: g.project,
      cropPx: g.cropPx
    };
  };

  /* Convert a point on the current base canvas into original-image normalized coords */
  PE.Editor.baseToOriginal = function (geom, bx, by, bw, bh) {
    var crop = geom.crop || { x: 0, y: 0, w: 1, h: 1 };
    var rx = crop.x + (bx / bw) * crop.w;
    var ry = crop.y + (by / bh) * crop.h;
    return PE.Editor.toOriginal(geom, rx, ry);
  };

  /* Full-quality render for saving (same order as preview, at 2560px) */
  PE.Editor.renderExport = function (state) {
    var r = PE.Editor.buildBase(state.full, state.geom, EXPORT_MAX, state.strokes, true,
      { face: state.face, values: state.shape });
    var pipeline = PE.buildPipeline(state.adj, PE.getPreset(state.filterId), state.filterStrength);
    PE.applyToCanvas(r.base, pipeline, null);
    return r.base;
  };
})();
