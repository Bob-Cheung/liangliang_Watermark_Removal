/**
 * Local, deterministic watermark-region detector.
 *
 * It looks for clusters of bright, low-chroma, locally contrasting strokes:
 * the visual signature of a light, semi-transparent text or wordmark overlay.
 * It is intentionally conservative. The UI always shows its candidates and
 * requires confirmation, so a miss can be repaired by drawing a region and a
 * false positive can be excluded.
 */

var DEFAULTS = {
  analysisEdge: 1024,
  blurRadiusRatio: 0.014,
  contrastThreshold: 14,
  minStrokeLuma: 105,
  maxStrokeChroma: 86,
  minComponentArea: 3,
  minBoxHeightRatio: 0.012,
  minBoxWidthRatio: 0.04,
  maxBoxHeightRatio: 0.22,
  maxAspect: 24,
  minAspect: 0.5,
  minFillRatio: 0.035,
  maxFillRatio: 0.62,
  maxRegions: 6,
  scoreThreshold: 0.85
};

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function clampBox(box) {
  var x0 = clamp(box.x, 0, 1);
  var y0 = clamp(box.y, 0, 1);
  var x1 = clamp(box.x + box.w, 0, 1);
  var y1 = clamp(box.y + box.h, 0, 1);
  return { x: round4(x0), y: round4(y0), w: round4(Math.max(0, x1 - x0)), h: round4(Math.max(0, y1 - y0)) };
}

function lumaAt(rgba, offset) {
  return 0.299 * rgba[offset] + 0.587 * rgba[offset + 1] + 0.114 * rgba[offset + 2];
}

function integralSum(integral, stride, x0, y0, x1, y1) {
  return integral[y1 * stride + x1] - integral[y0 * stride + x1] - integral[y1 * stride + x0] + integral[y0 * stride + x0];
}

function computeLocalMean(luma, width, height, radius) {
  var stride = width + 1;
  var integral = new Float64Array(stride * (height + 1));
  for (var y = 0; y < height; y++) {
    var rowSum = 0;
    var rowOffset = y * width;
    var prevRow = y * stride;
    var nextRow = (y + 1) * stride;
    for (var x = 0; x < width; x++) {
      rowSum += luma[rowOffset + x];
      integral[nextRow + x + 1] = integral[prevRow + x + 1] + rowSum;
    }
  }
  var mean = new Float32Array(width * height);
  for (var yy = 0; yy < height; yy++) {
    var y0 = Math.max(0, yy - radius);
    var y1 = Math.min(height, yy + radius + 1);
    var yOff = yy * width;
    for (var xx = 0; xx < width; xx++) {
      var x0 = Math.max(0, xx - radius);
      var x1 = Math.min(width, xx + radius + 1);
      var area = (x1 - x0) * (y1 - y0);
      mean[yOff + xx] = integralSum(integral, stride, x0, y0, x1, y1) / area;
    }
  }
  return mean;
}

function findComponents(candidate, width, height) {
  var n = width * height;
  var visited = new Uint8Array(n);
  var stack = new Int32Array(n);
  var components = [];
  for (var start = 0; start < n; start++) {
    if (!candidate[start] || visited[start]) continue;
    var top = 0;
    stack[top++] = start;
    visited[start] = 1;
    var minX = width;
    var minY = height;
    var maxX = 0;
    var maxY = 0;
    var area = 0;
    while (top > 0) {
      var index = stack[--top];
      var px = index % width;
      var py = (index / width) | 0;
      area++;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      var dy;
      var dx;
      for (dy = -1; dy <= 1; dy++) {
        var ny = py + dy;
        if (ny < 0 || ny >= height) continue;
        for (dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          var nx = px + dx;
          if (nx < 0 || nx >= width) continue;
          var ni = ny * width + nx;
          if (candidate[ni] && !visited[ni]) {
            visited[ni] = 1;
            stack[top++] = ni;
          }
        }
      }
    }
    components.push({
      x0: minX,
      y0: minY,
      x1: maxX + 1,
      y1: maxY + 1,
      w: maxX - minX + 1,
      h: maxY - minY + 1,
      area: area,
      cx: (minX + maxX + 1) / 2,
      cy: (minY + maxY + 1) / 2
    });
  }
  return components;
}

function unionFind(size) {
  var parent = new Int32Array(size);
  var rank = new Uint8Array(size);
  for (var i = 0; i < size; i++) parent[i] = i;
  function find(a) {
    var root = a;
    while (parent[root] !== root) root = parent[root];
    while (parent[a] !== a) {
      var next = parent[a];
      parent[a] = root;
      a = next;
    }
    return root;
  }
  function union(a, b) {
    var ra = find(a);
    var rb = find(b);
    if (ra === rb) return;
    if (rank[ra] < rank[rb]) {
      parent[ra] = rb;
    } else if (rank[ra] > rank[rb]) {
      parent[rb] = ra;
    } else {
      parent[rb] = ra;
      rank[ra]++;
    }
  }
  return { find: find, union: union };
}

function groupComponents(components) {
  var sorted = components.slice().sort(function (a, b) {
    return a.x0 - b.x0 || a.y0 - b.y0;
  });
  var uf = unionFind(sorted.length);
  for (var i = 0; i < sorted.length; i++) {
    var a = sorted[i];
    for (var j = i + 1; j < sorted.length; j++) {
      var b = sorted[j];
      var gap = b.x0 - a.x1;
      var maxGap = Math.max(0.9 * Math.max(a.h, b.h), 7);
      if (gap > maxGap) {
        if (gap > 2.8 * Math.max(a.h, b.h) + 24) break;
        continue;
      }
      var overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (overlap < 0.3 * Math.min(a.h, b.h)) continue;
      var ratio = Math.max(a.h, b.h) / Math.min(a.h, b.h);
      if (ratio > 3.2) continue;
      uf.union(i, j);
    }
  }
  var groups = Object.create(null);
  for (var k = 0; k < sorted.length; k++) {
    var root = uf.find(k);
    if (!groups[root]) groups[root] = [];
    groups[root].push(sorted[k]);
  }
  return Object.keys(groups).map(function (key) {
    return groups[key];
  });
}

function interquartile(values) {
  if (!values.length) return 0;
  var sorted = values.slice().sort(function (a, b) { return a - b; });
  return sorted[Math.floor(sorted.length / 2)];
}

function scoreGroup(group, width, height, options) {
  var x0 = width;
  var y0 = height;
  var x1 = 0;
  var y1 = 0;
  var totalArea = 0;
  var heights = [];
  var centerYSum = 0;
  for (var i = 0; i < group.length; i++) {
    var c = group[i];
    if (c.x0 < x0) x0 = c.x0;
    if (c.y0 < y0) y0 = c.y0;
    if (c.x1 > x1) x1 = c.x1;
    if (c.y1 > y1) y1 = c.y1;
    totalArea += c.area;
    heights.push(c.h);
    centerYSum += c.cy * c.area;
  }
  var bw = x1 - x0;
  var bh = y1 - y0;
  if (bh <= 0 || bw <= 0) return null;
  // A cluster cut off by the image edge is almost always a bright scene edge,
  // a foam line or a lens highlight rather than an overlay.
  if (x0 <= 1 || y0 <= 1 || x1 >= width - 1 || y1 >= height - 1) return null;
  var aspect = bw / bh;
  var fill = totalArea / (bw * bh);
  var medianH = interquartile(heights);
  var aligned = 0;
  var meanCy = centerYSum / Math.max(1, totalArea);
  var baselineSpread = 0;
  for (var j = 0; j < group.length; j++) {
    var cc = group[j];
    if (cc.h >= medianH * 0.35 && cc.h <= medianH * 2.1) aligned++;
    baselineSpread += Math.abs(cc.cy - meanCy);
  }
  baselineSpread /= group.length;

  var minH = Math.max(8, height * options.minBoxHeightRatio);
  var maxH = height * options.maxBoxHeightRatio;
  var minW = Math.max(22, width * options.minBoxWidthRatio);
  var pass = group.length >= 2 &&
    bh >= minH && bh <= maxH &&
    bw >= minW &&
    aspect >= options.minAspect && aspect <= options.maxAspect &&
    fill >= options.minFillRatio && fill <= options.maxFillRatio &&
    aligned / group.length >= 0.5 &&
    baselineSpread <= bh * 0.34;
  if (!pass) return null;

  var centerX = (x0 + x1) / 2 / width;
  var centerY = (y0 + y1) / 2 / height;
  var edgeDistance = Math.min(centerX, 1 - centerX, centerY, 1 - centerY);
  var edgeScore = edgeDistance <= 0.24 ? 0.28 : edgeDistance <= 0.34 ? 0.14 : 0.02;
  var countScore = Math.min(0.24, group.length * 0.035);
  var alignScore = aligned / group.length * 0.16;
  var fillScore = (fill >= 0.06 && fill <= 0.42) ? 0.14 : 0.04;
  var baselineScore = (1 - baselineSpread / (bh * 0.34)) * 0.1;
  var score = clamp(0.2 + edgeScore + countScore + alignScore + fillScore + baselineScore, 0, 1);
  if (score < options.scoreThreshold) return null;

  var padX = Math.max(4, Math.round(bh * 0.2));
  var padY = Math.max(3, Math.round(bh * 0.2));
  var expanded = {
    x: (x0 - padX) / width,
    y: (y0 - padY) / height,
    w: (bw + padX * 2) / width,
    h: (bh + padY * 2) / height
  };
  return {
    box: clampBox(expanded),
    confidence: Math.round(score * 100) / 100,
    kind: aspect > 1.25 ? "text" : "logo",
    pixels: group.length
  };
}

function overlaps(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/**
 * @param {Uint8ClampedArray|Uint8Array} rgba
 * @param {number} width
 * @param {number} height
 * @param {object} [overrides]
 * @returns {{regions: Array, stats: object}}
 */
function analyzeRgba(rgba, width, height, overrides) {
  var options = Object.assign({}, DEFAULTS, overrides || {});
  if (!rgba || rgba.length < width * height * 4 || width < 16 || height < 16) {
    return { regions: [], stats: { components: 0, candidatePixels: 0 } };
  }
  var n = width * height;
  var luma = new Float32Array(n);
  for (var i = 0; i < n; i++) {
    var p = i * 4;
    luma[i] = lumaAt(rgba, p);
  }
  var radius = Math.max(5, Math.round(Math.min(width, height) * options.blurRadiusRatio));
  var mean = computeLocalMean(luma, width, height, radius);
  var candidate = new Uint8Array(n);
  var candidateCount = 0;
  for (var idx = 0; idx < n; idx++) {
    var off = idx * 4;
    var r = rgba[off];
    var g = rgba[off + 1];
    var b = rgba[off + 2];
    var maxC = Math.max(r, g, b);
    var minC = Math.min(r, g, b);
    if (luma[idx] - mean[idx] >= options.contrastThreshold &&
        luma[idx] >= options.minStrokeLuma &&
        maxC - minC <= options.maxStrokeChroma) {
      candidate[idx] = 1;
      candidateCount++;
    }
  }

  // Remove isolated grain: keep a candidate only if it has at least one neighbour.
  var cleaned = new Uint8Array(n);
  for (var y = 1; y < height - 1; y++) {
    var row = y * width;
    for (var x = 1; x < width - 1; x++) {
      var pos = row + x;
      if (!candidate[pos]) continue;
      var hasNeighbour = false;
      for (var dy = -1; dy <= 1 && !hasNeighbour; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (candidate[pos + dy * width + dx]) { hasNeighbour = true; break; }
        }
      }
      if (hasNeighbour) cleaned[pos] = 1;
    }
  }

  var components = findComponents(cleaned, width, height).filter(function (c) {
    return c.area >= options.minComponentArea && c.area <= n * 0.04;
  });
  var groups = groupComponents(components);
  var candidatesOut = [];
  for (var gi = 0; gi < groups.length; gi++) {
    var scored = scoreGroup(groups[gi], width, height, options);
    if (scored) candidatesOut.push(scored);
  }
  candidatesOut.sort(function (a, b) { return b.confidence - a.confidence; });
  var selected = [];
  for (var si = 0; si < candidatesOut.length; si++) {
    var duplicate = false;
    for (var sj = 0; sj < selected.length; sj++) {
      if (overlaps(candidatesOut[si].box, selected[sj].box)) { duplicate = true; break; }
    }
    if (!duplicate) selected.push(candidatesOut[si]);
    if (selected.length >= options.maxRegions) break;
  }
  return {
    regions: selected,
    // Optional analysis-resolution stroke map. It is only used to focus the
    // repair on glyph-shaped holes; it is never persisted or uploaded.
    strokeMask: options.includeMask ? cleaned : undefined,
    maskWidth: options.includeMask ? width : undefined,
    maskHeight: options.includeMask ? height : undefined,
    stats: {
      components: components.length,
      candidatePixels: candidateCount,
      blurRadius: radius
    }
  };
}

module.exports = {
  DEFAULTS: DEFAULTS,
  analyzeRgba: analyzeRgba,
  lumaAt: lumaAt
};
