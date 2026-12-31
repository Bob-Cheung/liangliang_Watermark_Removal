/**
 * Pure helpers for time-varying video masks.
 *
 * A timed region is a normal MaskVersion region with startSec/endSec in
 * seconds from the start of the clip. Intervals are half-open [start,end), so
 * a region 0–5 is active for frames before 5s and inactive from 5s onward.
 */

function round(value, digits) {
  var factor = Math.pow(10, digits == null ? 3 : digits);
  return Math.round(value * factor) / factor;
}

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function regionRange(region, durationSec) {
  var duration = Number(durationSec);
  if (!Number.isFinite(duration) || duration < 0) duration = 0;
  var start = Number(region && region.startSec);
  var end = Number(region && region.endSec);
  if (!Number.isFinite(start)) start = 0;
  if (!Number.isFinite(end)) end = duration;
  start = clampNumber(start, 0, duration);
  end = clampNumber(end, 0, duration);
  if (end < start) {
    var temp = start;
    start = end;
    end = temp;
  }
  return { startSec: round(start, 3), endSec: round(end, 3) };
}

function isRegionActiveAt(region, timeSec, durationSec) {
  var range = regionRange(region, durationSec);
  if (range.endSec <= range.startSec) return false;
  return timeSec >= range.startSec && timeSec < range.endSec;
}

/**
 * Up to 16 reference times: every second plus a near-end sample. The near-end
 * sample helps detect watermarks that only appear in the final moments.
 */
function sampleTimes(durationSec, maxSamples) {
  var duration = Number(durationSec);
  if (!Number.isFinite(duration) || duration <= 0) return [0];
  var max = Math.max(2, Number(maxSamples) || 16);
  var output = [];
  var t = 0;
  while (t < duration - 0.05 && output.length < max - 1) {
    output.push(round(t, 3));
    t += 1;
  }
  var nearEnd = Math.max(0, duration - 0.15);
  nearEnd = round(Math.min(nearEnd, Math.max(0, duration - 0.001)), 3);
  if (!output.length || nearEnd - output[output.length - 1] > 0.02) {
    if (output.length < max) output.push(nearEnd);
  }
  if (!output.length) output.push(0);
  return output;
}

function boxOf(region) {
  var box = region && region.box ? region.box : region;
  if (!box) return null;
  var x = Number(box.x), y = Number(box.y), w = Number(box.w), h = Number(box.h);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
  return { x: x, y: y, w: w, h: h };
}

function intersection(a, b) {
  var x0 = Math.max(a.x, b.x);
  var y0 = Math.max(a.y, b.y);
  var x1 = Math.min(a.x + a.w, b.x + b.w);
  var y1 = Math.min(a.y + a.h, b.y + b.h);
  if (x1 <= x0 || y1 <= y0) return 0;
  return (x1 - x0) * (y1 - y0);
}

function iou(a, b) {
  var inter = intersection(a, b);
  if (!inter) return 0;
  var union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Group detections in different sample frames by overlapping bounding boxes
 * and infer a conservative active interval for each fixed-position watermark.
 *
 * Boundary rule: extend to the adjacent negative sample and then let the user
 * review/edit the seconds. This avoids leaving watermark frames just before
 * the first positive sample or just after the last positive sample.
 *
 * @param {Array<{timeSec:number,regions:Array}>} samples
 * @param {number} durationSec
 * @returns {Array<{box:object,confidence:number,startSec:number,endSec:number}>}
 */
function inferTimedRegions(samples, durationSec) {
  var duration = Math.max(0, Number(durationSec) || 0);
  var ordered = (samples || []).map(function (sample) {
    return { timeSec: Number(sample.timeSec) || 0, regions: sample.regions || [] };
  }).sort(function (a, b) { return a.timeSec - b.timeSec; });
  var groups = [];
  for (var si = 0; si < ordered.length; si++) {
    var sample = ordered[si];
    var assigned = [];
    var reserved = {};
    for (var ri = 0; ri < sample.regions.length; ri++) {
      var box = boxOf(sample.regions[ri]);
      if (!box) continue;
      var bestIndex = -1;
      var bestScore = 0.25;
      for (var gi = 0; gi < groups.length; gi++) {
        var group = groups[gi];
        if (group.lastSampleIndex === si) continue;
        if (reserved[gi]) continue;
        var score = iou(box, group.lastBox);
        if (score > bestScore) { bestScore = score; bestIndex = gi; }
      }
      if (bestIndex >= 0) {
        reserved[bestIndex] = true;
        assigned.push({ groupIndex: bestIndex, box: box, confidence: Number(sample.regions[ri].confidence) || 0 });
      } else {
        groups.push({
          lastBox: box, lastSampleIndex: si,
          detections: [{ sampleIndex: si, box: box, confidence: Number(sample.regions[ri].confidence) || 0 }]
        });
      }
    }
    for (var ai = 0; ai < assigned.length; ai++) {
      var assignment = assigned[ai];
      var target = groups[assignment.groupIndex];
      target.detections.push({ sampleIndex: si, box: assignment.box, confidence: assignment.confidence });
      target.lastBox = assignment.box;
      target.lastSampleIndex = si;
    }
  }
  var regions = [];
  for (var g = 0; g < groups.length; g++) {
    var item = groups[g];
    var sum = { x: 0, y: 0, w: 0, h: 0 };
    var confidence = 0;
    var indexes = [];
    for (var d = 0; d < item.detections.length; d++) {
      var det = item.detections[d];
      sum.x += det.box.x; sum.y += det.box.y; sum.w += det.box.w; sum.h += det.box.h;
      confidence = Math.max(confidence, det.confidence);
      indexes.push(det.sampleIndex);
    }
    var count = item.detections.length;
    var firstIndex = Math.min.apply(null, indexes);
    var lastIndex = Math.max.apply(null, indexes);
    var startSec = firstIndex > 0 && ordered[firstIndex - 1] ? ordered[firstIndex - 1].timeSec : 0;
    var endSec = lastIndex + 1 < ordered.length ? ordered[lastIndex + 1].timeSec : duration;
    startSec = round(clampNumber(startSec, 0, duration), 1);
    endSec = round(clampNumber(endSec, 0, duration), 1);
    if (endSec <= startSec) endSec = Math.min(duration, round(startSec + 0.1, 1));
    regions.push({
      box: { x: round(sum.x / count, 6), y: round(sum.y / count, 6), w: round(sum.w / count, 6), h: round(sum.h / count, 6) },
      confidence: confidence,
      startSec: startSec,
      endSec: endSec
    });
  }
  regions.sort(function (a, b) { return a.startSec - b.startSec || a.box.x - b.box.x || a.box.y - b.box.y; });
  return regions;
}

module.exports = {
  regionRange: regionRange,
  isRegionActiveAt: isRegionActiveAt,
  sampleTimes: sampleTimes,
  inferTimedRegions: inferTimedRegions,
  iou: iou
};
