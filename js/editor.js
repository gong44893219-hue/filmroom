/* FILMROOM — image model, geometry and export rendering */
(function () {
  'use strict';
  var PE = window.PE = window.PE || {};

  var PREVIEW_MAX = 1600;
  var EXPORT_MAX = 2560;

  PE.Editor = { PREVIEW_MAX: PREVIEW_MAX, EXPORT_MAX: EXPORT_MAX };

  PE.Editor.makeFullCanvas = function (img, maxLong) {
    var iw = img.width || img.naturalWidth;
    var ih = img.height || img.naturalHeight;
    var s = Math.min(1, maxLong / Math.max(iw, ih));
    var c = PE.newCanvas(Math.round(iw * s), Math.round(ih * s));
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

  /* Build a base canvas at some resolution with geometry baked in and strokes replayed. */
  PE.Editor.buildBase = function (full, geom, maxLong, strokes, wantRef) {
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

    var ref = null;
    if (wantRef) {
      ref = PE.newCanvas(bw, bh);
      PE.ctx(ref).drawImage(base, 0, 0);
    }

    var project = function (points, W, H) {
      var out = [];
      for (var i = 0; i < points.length; i++) {
        var rp = toRotated(geom, points[i][0], points[i][1]);
        out.push([(rp[0] - crop.x) / crop.w * W, (rp[1] - crop.y) / crop.h * H]);
      }
      return out;
    };

    /* stroke radius = s.size * full.width (px) * (base px per rotated px) */
    var radiusScale = full.width * (bw / cw);

    if (strokes && strokes.length) {
      var saved = strokes;
      PE.Brush.replay(base, ref, saved, project, radiusScale);
    }

    return {
      base: base, ref: ref, scale: scale,
      width: bw, height: bh,
      radiusScale: radiusScale,
      project: project,
      cropPx: { w: cw, h: ch, full: rs }
    };
  };

  /* Convert a point on the current base canvas into original-image normalized coords */
  PE.Editor.baseToOriginal = function (geom, bx, by, bw, bh) {
    var crop = geom.crop || { x: 0, y: 0, w: 1, h: 1 };
    var rx = crop.x + (bx / bw) * crop.w;
    var ry = crop.y + (by / bh) * crop.h;
    return PE.Editor.toOriginal(geom, rx, ry);
  };

  /* Full-quality render for saving */
  PE.Editor.renderExport = function (state) {
    var r = PE.Editor.buildBase(state.full, state.geom, EXPORT_MAX, state.strokes, true);
    var pipeline = PE.buildPipeline(state.adj, PE.getPreset(state.filterId), state.filterStrength);
    PE.applyToCanvas(r.base, pipeline, null);
    return r.base;
  };
})();
