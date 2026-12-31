/**
 * Immutable mask versions, normalized geometry and the mapping from an
 * automatic detection to a glyph-shaped repair mask.
 */

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round6(value) {
  return Math.round(value * 1000000) / 1000000;
}

function cleanRect(rect) {
  var x = Number(rect.x);
  var y = Number(rect.y);
  var w = Number(rect.w);
  var h = Number(rect.h);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  var x0 = clamp(Math.min(x, x + w), 0, 1);
  var y0 = clamp(Math.min(y, y + h), 0, 1);
  var x1 = clamp(Math.max(x, x + w), 0, 1);
  var y1 = clamp(Math.max(y, y + h), 0, 1);
  if (x1 - x0 < 0.004 || y1 - y0 < 0.004) return null;
  return { x: round6(x0), y: round6(y0), w: round6(x1 - x0), h: round6(y1 - y0) };
}

function copyRegion(region) {
  return {
    id: region.id,
    x: region.x,
    y: region.y,
    w: region.w,
    h: region.h,
    source: region.source,
    confidence: region.confidence
  };
}

function createAutoVersion(detectedRegions, now) {
  var regions = [];
  for (var i = 0; i < (detectedRegions || []).length; i++) {
    var d = detectedRegions[i];
    var box = d.box || d;
    var clean = cleanRect(box);
    if (!clean) continue;
    clean.id = "a" + (i + 1);
    clean.source = "auto";
    clean.confidence = typeof d.confidence === "number" ? d.confidence : 0;
    regions.push(clean);
  }
  return {
    id: "v0",
    parentId: null,
    createdAt: now,
    change: "auto",
    manual: false,
    regions: regions
  };
}

function findVersion(versions, versionId) {
  for (var i = 0; i < versions.length; i++) if (versions[i].id === versionId) return versions[i];
  return null;
}

function appendVersion(versions, parent, regions, change, now) {
  var maxNumber = -1;
  for (var i = 0; i < versions.length; i++) {
    var match = /^v(\d+)$/.exec(versions[i].id);
    if (match) maxNumber = Math.max(maxNumber, Number(match[1]));
  }
  var next = {
    id: "v" + (maxNumber + 1),
    parentId: parent.id,
    createdAt: now,
    change: change,
    manual: true,
    regions: regions.map(copyRegion)
  };
  return next;
}

/** Add a user-drawn rectangle and return new arrays; inputs are not mutated. */
function addUserRegion(versions, currentVersionId, rect, now) {
  var parent = findVersion(versions, currentVersionId);
  var clean = parent && cleanRect(rect);
  if (!parent || !clean) return null;
  var nextId = "u" + (versions.length + 1) + "-" + (parent.regions.length + 1);
  clean.id = nextId;
  clean.source = "user";
  var regions = parent.regions.map(copyRegion);
  regions.push(clean);
  var next = appendVersion(versions, parent, regions, "user-add", now);
  return { versions: versions.concat([next]), version: next };
}

/** Exclude one whole region and return new arrays; inputs are not mutated. */
function removeRegion(versions, currentVersionId, regionId, now) {
  var parent = findVersion(versions, currentVersionId);
  if (!parent) return null;
  var found = false;
  var regions = [];
  for (var i = 0; i < parent.regions.length; i++) {
    if (parent.regions[i].id === regionId) found = true;
    else regions.push(copyRegion(parent.regions[i]));
  }
  if (!found) return null;
  var next = appendVersion(versions, parent, regions, "user-exclude", now);
  return { versions: versions.concat([next]), version: next };
}

function undoVersion(versions, currentVersionId) {
  var current = findVersion(versions, currentVersionId);
  if (!current || !current.parentId) return currentVersionId;
  return current.parentId;
}

function hasRegions(version) {
  return !!(version && version.regions && version.regions.length > 0);
}

function classification(version) {
  return version && version.manual ? "corrected" : "auto";
}

/**
 * Hit-test a normalized pointer position against a MaskVersion.
 * Later regions are painted on top, so they win when regions overlap.
 */
function findRegionAtPoint(version, x, y) {
  if (!version || !version.regions || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  for (var i = version.regions.length - 1; i >= 0; i--) {
    var r = version.regions[i];
    if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return r;
  }
  return null;
}

function countMask(mask) {
  var count = 0;
  for (var i = 0; i < mask.length; i++) if (mask[i]) count++;
  return count;
}

/** Mark a normalized rectangle into an existing Uint8Array mask. */
function markRect(mask, width, height, rect, value) {
  var x0 = clamp(Math.floor(rect.x * width), 0, width);
  var y0 = clamp(Math.floor(rect.y * height), 0, height);
  var x1 = clamp(Math.ceil((rect.x + rect.w) * width), 0, width);
  var y1 = clamp(Math.ceil((rect.y + rect.h) * height), 0, height);
  for (var y = y0; y < y1; y++) {
    var row = y * width;
    for (var x = x0; x < x1; x++) mask[row + x] = value;
  }
  return (x1 - x0) * (y1 - y0);
}

/** Square dilation via two sliding-window passes, O(width*height). */
function dilateMask(mask, width, height, radius) {
  if (!radius || radius < 1) return Uint8Array.from(mask);
  var n = width * height;
  var temp = new Uint8Array(n);
  var output = new Uint8Array(n);
  for (var y = 0; y < height; y++) {
    var row = y * width;
    var count = 0;
    for (var x = -radius; x < width + radius; x++) {
      var addX = x + radius;
      if (addX >= 0 && addX < width && mask[row + addX]) count++;
      var removeX = x - radius - 1;
      if (removeX >= 0 && removeX < width && mask[row + removeX]) count--;
      if (x >= 0 && x < width && count > 0) temp[row + x] = 1;
    }
  }
  for (var xx = 0; xx < width; xx++) {
    var cnt = 0;
    for (var yy = -radius; yy < height + radius; yy++) {
      var addY = yy + radius;
      if (addY >= 0 && addY < height && temp[addY * width + xx]) cnt++;
      var removeY = yy - radius - 1;
      if (removeY >= 0 && removeY < height && temp[removeY * width + xx]) cnt--;
      if (yy >= 0 && yy < height && cnt > 0) output[yy * width + xx] = 1;
    }
  }
  return output;
}

function shadowPadding(width, height) {
  // A little beyond the rendered stroke removes the soft shadow and
  // antialiased fringe as well; too small a pad leaves readable grey ghosts.
  return clamp(Math.round(7 * Math.max(width, height) / 1440), 6, 14);
}

/**
 * Build a full-resolution repair mask for a selected MaskVersion.
 *
 * Auto regions get a focused glyph-shaped mask from the detector's temporary
 * stroke map (dilated to include the soft shadow). User-drawn regions are
 * filled as complete rectangles. The stroke map is passed in memory only and
 * never stored in the task record, summary or diagnostics.
 *
 * @param {{regions:Array}} version
 * @param {{width:number,height:number,analysisWidth:number,analysisHeight:number,strokeMask:Uint8Array}} input
 */
function buildHoleMask(version, input) {
  var width = input.width;
  var height = input.height;
  var aw = input.analysisWidth;
  var ah = input.analysisHeight;
  var strokeMask = input.strokeMask;
  var n = width * height;
  var base = new Uint8Array(n);
  var autoRefined = 0;
  var autoFallback = 0;
  var manualRegions = 0;
  var regions = version && version.regions ? version.regions : [];
  for (var i = 0; i < regions.length; i++) {
    var region = regions[i];
    if (region.source !== "auto" || !strokeMask) {
      markRect(base, width, height, region, 1);
      if (region.source === "user") manualRegions++;
      continue;
    }
    var ax0 = clamp(Math.floor(region.x * aw), 0, aw - 1);
    var ay0 = clamp(Math.floor(region.y * ah), 0, ah - 1);
    var ax1 = clamp(Math.ceil((region.x + region.w) * aw), ax0 + 1, aw);
    var ay1 = clamp(Math.ceil((region.y + region.h) * ah), ay0 + 1, ah);
    var found = false;
    for (var ay = ay0; ay < ay1; ay++) {
      for (var ax = ax0; ax < ax1; ax++) {
        if (!strokeMask[ay * aw + ax]) continue;
        found = true;
        var px0 = Math.floor(ax * width / aw);
        var py0 = Math.floor(ay * height / ah);
        var px1 = Math.max(px0 + 1, Math.min(width, Math.ceil((ax + 1) * width / aw)));
        var py1 = Math.max(py0 + 1, Math.min(height, Math.ceil((ay + 1) * height / ah)));
        for (var py = py0; py < py1; py++) {
          var pRow = py * width;
          for (var px = px0; px < px1; px++) base[pRow + px] = 1;
        }
      }
    }
    if (found) autoRefined++;
    else {
      autoFallback++;
      markRect(base, width, height, region, 1);
    }
  }
  var radius = shadowPadding(width, height);
  var mask = dilateMask(base, width, height, radius);
  return {
    mask: mask,
    radius: radius,
    count: countMask(mask),
    autoRefined: autoRefined,
    autoFallback: autoFallback,
    manualRegions: manualRegions
  };
}

module.exports = {
  cleanRect: cleanRect,
  createAutoVersion: createAutoVersion,
  findVersion: findVersion,
  addUserRegion: addUserRegion,
  removeRegion: removeRegion,
  undoVersion: undoVersion,
  hasRegions: hasRegions,
  classification: classification,
  findRegionAtPoint: findRegionAtPoint,
  markRect: markRect,
  dilateMask: dilateMask,
  shadowPadding: shadowPadding,
  buildHoleMask: buildHoleMask
};
