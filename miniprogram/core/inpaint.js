/**
 * On-device masked image completion.
 *
 * First release uses a stable edge-aware diffusion fill: a weighted nearby
 * known-pixel seed followed by Gauss-Seidel relaxation inside the mask only.
 * That makes it deterministic, quick for the small glyph-shaped masks produced
 * by the detector, and safe: no pixel outside the selected mask is written.
 *
 * The generator yields between small slices so the mini program can update its
 * progress label and observe a cancel request; Node tests drive it synchronously.
 * The caller is responsible for exporting a usable file and checking it.
 */

var DEFAULTS = {
  sampleRadius: 2,
  relaxIterations: 140,
  convergenceEpsilon: 0.05,
  reportEvery: 6,
  mergeGapRatio: 0.018,
  minMergeGap: 12,
  maxMergeGap: 72
};

function clampInt(value, min, max) {
  return Math.max(min, Math.min(max, Math.round(value)));
}

function toPixelRects(rects, width, height) {
  var result = [];
  for (var i = 0; i < rects.length; i++) {
    var r = rects[i];
    var x0 = clampInt(Math.floor(r.x * width), 0, width);
    var y0 = clampInt(Math.floor(r.y * height), 0, height);
    var x1 = clampInt(Math.ceil((r.x + r.w) * width), 0, width);
    var y1 = clampInt(Math.ceil((r.y + r.h) * height), 0, height);
    if (x1 > x0 && y1 > y0) result.push({ x0: x0, y0: y0, x1: x1, y1: y1 });
  }
  return result;
}

function buildRectMask(rects, width, height) {
  var mask = new Uint8Array(width * height);
  var count = 0;
  for (var k = 0; k < rects.length; k++) {
    var r = rects[k];
    for (var y = r.y0; y < r.y1; y++) {
      var row = y * width;
      for (var x = r.x0; x < r.x1; x++) {
        if (!mask[row + x]) {
          mask[row + x] = 1;
          count++;
        }
      }
    }
  }
  return { mask: mask, count: count };
}

/**
 * Find groups of nearby mask components. Separate groups get separate local
 * regions, keeping memory bounded when two watermarks are far apart.
 */
function findMaskGroups(mask, width, height, mergeGap) {
  var n = width * height;
  var count = 0;
  for (var i = 0; i < n; i++) if (mask[i]) count++;
  var visited = new Uint8Array(n);
  var stack = new Int32Array(count);
  var boxes = [];
  for (var start = 0; start < n; start++) {
    if (!mask[start] || visited[start]) continue;
    var top = 0;
    stack[top++] = start;
    visited[start] = 1;
    var minX = width;
    var minY = height;
    var maxX = 0;
    var maxY = 0;
    while (top > 0) {
      var idx = stack[--top];
      var x = idx % width;
      var y = (idx / width) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (var dy = -1; dy <= 1; dy++) {
        var ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (var dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          var nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          var ni = ny * width + nx;
          if (mask[ni] && !visited[ni]) {
            visited[ni] = 1;
            stack[top++] = ni;
          }
        }
      }
    }
    boxes.push({ x0: minX, y0: minY, x1: maxX + 1, y1: maxY + 1 });
  }
  if (!boxes.length) return [];

  var parent = [];
  for (var bi = 0; bi < boxes.length; bi++) parent.push(bi);
  function find(a) {
    while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; }
    return a;
  }
  function union(a, b) {
    var ra = find(a);
    var rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  }
  for (var ai = 0; ai < boxes.length; ai++) {
    var a = boxes[ai];
    for (var bj = ai + 1; bj < boxes.length; bj++) {
      var b = boxes[bj];
      if (a.x0 - mergeGap < b.x1 && a.x1 + mergeGap > b.x0 &&
          a.y0 - mergeGap < b.y1 && a.y1 + mergeGap > b.y0) {
        union(ai, bj);
      }
    }
  }
  var grouped = {};
  for (var k = 0; k < boxes.length; k++) {
    var root = find(k);
    if (!grouped[root]) grouped[root] = { x0: boxes[k].x0, y0: boxes[k].y0, x1: boxes[k].x1, y1: boxes[k].y1 };
    var g = grouped[root];
    if (boxes[k].x0 < g.x0) g.x0 = boxes[k].x0;
    if (boxes[k].y0 < g.y0) g.y0 = boxes[k].y0;
    if (boxes[k].x1 > g.x1) g.x1 = boxes[k].x1;
    if (boxes[k].y1 > g.y1) g.y1 = boxes[k].y1;
  }
  return Object.keys(grouped).map(function (key) { return grouped[key]; });
}

/**
 * Fill the mask to completion without asynchrony. Convenient for tests/tools.
 */
function inpaintSync(rgba, width, height, rects, options) {
  var iterator = inpaintImage(rgba, width, height, rects, options);
  var next = iterator.next();
  while (!next.done) next = iterator.next();
  return { rgba: rgba, stats: next.value };
}

/**
 * @param {Uint8ClampedArray|Uint8Array} rgba mutated only where the mask is set
 * @param {number} width
 * @param {number} height
 * @param {Array<{x:number,y:number,w:number,h:number}>} normalizedRects
 * @param {{holeMask?: Uint8Array}} [options]
 * @yields {{stage: string, progress: number, iterations?: number}}
 */
function* inpaintImage(rgba, width, height, normalizedRects, options) {
  var opts = Object.assign({}, DEFAULTS, options || {});
  var externalMask = opts.holeMask && opts.holeMask.length === width * height ? opts.holeMask : null;
  var globalMask;
  var totalMasked;
  if (externalMask) {
    globalMask = externalMask;
    totalMasked = 0;
    for (var c = 0; c < globalMask.length; c++) if (globalMask[c]) totalMasked++;
    if (!totalMasked) return { iterations: 0, filledPixels: 0, groups: 0, method: "edge-aware-diffusion" };
  } else {
    var pixelRects = toPixelRects(normalizedRects || [], width, height);
    var built = buildRectMask(pixelRects, width, height);
    globalMask = built.mask;
    totalMasked = built.count;
    if (!totalMasked) return { iterations: 0, filledPixels: 0, groups: 0, method: "edge-aware-diffusion" };
  }

  var mergeGap = clampInt(Math.min(width, height) * opts.mergeGapRatio, opts.minMergeGap, opts.maxMergeGap);
  var groups = findMaskGroups(globalMask, width, height, mergeGap);
  var margin = 2;
  var filledTotal = 0;
  var iterationsTotal = 0;
  var widthForProgress = Math.max(1, totalMasked);

  yield { stage: "prepare", progress: 0 };

  for (var gi = 0; gi < groups.length; gi++) {
    var bounds = groups[gi];
    var rx0 = Math.max(0, bounds.x0 - margin);
    var ry0 = Math.max(0, bounds.y0 - margin);
    var rx1 = Math.min(width, bounds.x1 + margin);
    var ry1 = Math.min(height, bounds.y1 + margin);
    var rw = rx1 - rx0;
    var rh = ry1 - ry0;
    var len = rw * rh;
    var R = new Float32Array(len);
    var G = new Float32Array(len);
    var B = new Float32Array(len);
    var localMask = new Uint8Array(len);
    var localCount = 0;
    for (var ly = 0; ly < rh; ly++) {
      var srcRow = (ry0 + ly) * width + rx0;
      var dstRow = ly * rw;
      for (var lx = 0; lx < rw; lx++) {
        var srcPos = srcRow + lx;
        var dstPos = dstRow + lx;
        R[dstPos] = rgba[srcPos * 4];
        G[dstPos] = rgba[srcPos * 4 + 1];
        B[dstPos] = rgba[srcPos * 4 + 2];
        if (globalMask[srcPos]) {
          localMask[dstPos] = 1;
          localCount++;
        }
      }
    }
    if (!localCount) continue;

    // Multi-source BFS from hole pixels touching a known 4-neighbour. The BFS
    // order is the layer order used for the initial interpolation.
    var queue = [];
    var head = 0;
    function touchesKnown(x, y) {
      if (x > 0 && !localMask[y * rw + x - 1]) return true;
      if (x + 1 < rw && !localMask[y * rw + x + 1]) return true;
      if (y > 0 && !localMask[(y - 1) * rw + x]) return true;
      if (y + 1 < rh && !localMask[(y + 1) * rw + x]) return true;
      return false;
    }
    for (var sy = 0; sy < rh; sy++) {
      for (var sx = 0; sx < rw; sx++) {
        var sp = sy * rw + sx;
        if (localMask[sp] && touchesKnown(sx, sy)) queue.push(sp);
      }
    }
    if (!queue.length) {
      var noBoundary = new Error("MASK_HAS_NO_KNOWN_BOUNDARY");
      noBoundary.code = "MASK_HAS_NO_KNOWN_BOUNDARY";
      throw noBoundary;
    }
    var knownOrFilled = new Uint8Array(len);
    for (var kk = 0; kk < len; kk++) if (!localMask[kk]) knownOrFilled[kk] = 1;
    var sr = opts.sampleRadius;

    function seedOne(pos) {
      var x = pos % rw;
      var y = (pos / rw) | 0;
      var sumR = 0, sumG = 0, sumB = 0, sumW = 0;
      for (var dy = -sr; dy <= sr; dy++) {
        var yy = y + dy;
        if (yy < 0 || yy >= rh) continue;
        for (var dx = -sr; dx <= sr; dx++) {
          if (dx === 0 && dy === 0) continue;
          var xx = x + dx;
          if (xx < 0 || xx >= rw) continue;
          var q = yy * rw + xx;
          if (!knownOrFilled[q]) continue;
          var wt = 1 / (dx * dx + dy * dy);
          sumR += R[q] * wt; sumG += G[q] * wt; sumB += B[q] * wt; sumW += wt;
        }
      }
      if (sumW > 0) {
        R[pos] = sumR / sumW;
        G[pos] = sumG / sumW;
        B[pos] = sumB / sumW;
      }
      knownOrFilled[pos] = 1;
    }

    // Layer-by-layer seed, then allow BFS to reach the remaining pixels.
    var seeded = new Uint8Array(len);
    for (var qi = 0; qi < queue.length; qi++) {
      var pos = queue[qi];
      seedOne(pos);
      seeded[pos] = 1;
      var qx = pos % rw;
      var qy = (pos / rw) | 0;
      var nbs = [[qx - 1, qy], [qx + 1, qy], [qx, qy - 1], [qx, qy + 1]];
      for (var ni = 0; ni < nbs.length; ni++) {
        var nx = nbs[ni][0];
        var ny = nbs[ni][1];
        if (nx < 0 || nx >= rw || ny < 0 || ny >= rh) continue;
        var np = ny * rw + nx;
        if (localMask[np] && !seeded[np]) {
          seeded[np] = 1;
          queue.push(np);
        }
      }
    }
    // In case a layer has no already-known neighbour (unlikely for connected
    // holes), seed any remaining pixel from already seeded neighbours.
    for (var remainSeed = 0; remainSeed < queue.length; remainSeed++) {
      var rp = queue[remainSeed];
      if (!knownOrFilled[rp]) seedOne(rp);
    }

    var seededCount = 0;
    for (var sc = 0; sc < queue.length; sc++) if (seeded[queue[sc]] && localMask[queue[sc]]) seededCount++;
    filledTotal += seededCount;
    yield { stage: "seed", progress: Math.min(0.35, filledTotal / widthForProgress * 0.35), iterations: 0 };

    // Gauss-Seidel relaxation. Only interior ROI pixels are touched; if a hole
    // touches the image edge, its seed value is kept at that border.
    var maxIters = typeof opts.relaxIterations === "number" ? opts.relaxIterations : DEFAULTS.relaxIterations;
    var iters = 0;
    for (var it = 1; it <= maxIters; it++) {
      iters = it;
      var maxDelta = 0;
      for (var y2 = 1; y2 < rh - 1; y2++) {
        var row2 = y2 * rw;
        for (var x2 = 1; x2 < rw - 1; x2++) {
          var p2 = row2 + x2;
          if (!localMask[p2]) continue;
          var nr = (R[p2 - 1] + R[p2 + 1] + R[p2 - rw] + R[p2 + rw]) * 0.25;
          var ng = (G[p2 - 1] + G[p2 + 1] + G[p2 - rw] + G[p2 + rw]) * 0.25;
          var nb = (B[p2 - 1] + B[p2 + 1] + B[p2 - rw] + B[p2 + rw]) * 0.25;
          var delta = Math.abs(nr - R[p2]) + Math.abs(ng - G[p2]) + Math.abs(nb - B[p2]);
          if (delta > maxDelta) maxDelta = delta;
          R[p2] = nr; G[p2] = ng; B[p2] = nb;
        }
      }
      if (it % opts.reportEvery === 0 || it === maxIters || maxDelta < opts.convergenceEpsilon) {
        yield {
          stage: "relax",
          progress: 0.35 + 0.64 * (it / maxIters),
          iterations: it
        };
      }
      if (maxDelta < opts.convergenceEpsilon) break;
    }
    iterationsTotal += iters;

    for (var wy = 0; wy < rh; wy++) {
      for (var wx = 0; wx < rw; wx++) {
        var lp = wy * rw + wx;
        if (!localMask[lp]) continue;
        var gp = ((ry0 + wy) * width + rx0 + wx) * 4;
        rgba[gp] = Math.max(0, Math.min(255, Math.round(R[lp])));
        rgba[gp + 1] = Math.max(0, Math.min(255, Math.round(G[lp])));
        rgba[gp + 2] = Math.max(0, Math.min(255, Math.round(B[lp])));
      }
    }
  }

  yield { stage: "finish", progress: 1 };
  return {
    iterations: iterationsTotal,
    filledPixels: totalMasked,
    groups: groups.length,
    method: "edge-aware-diffusion",
    patchRadius: 0,
    searchRadius: 0,
    fallbackPixels: 0
  };
}

/** Convenience for tests and tools that only need a resulting mask. */
function countMask(mask) {
  var n = 0;
  for (var i = 0; i < mask.length; i++) if (mask[i]) n++;
  return n;
}

module.exports = {
  DEFAULTS: DEFAULTS,
  inpaintImage: inpaintImage,
  inpaintSync: inpaintSync,
  buildRectMask: buildRectMask,
  findMaskGroups: findMaskGroups,
  countMask: countMask
};
