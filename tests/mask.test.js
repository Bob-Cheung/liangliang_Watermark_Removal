const test = require("node:test");
const assert = require("node:assert/strict");
const mask = require("../miniprogram/core/mask");

function autoVersion() {
  return mask.createAutoVersion([
    { box: { x: 0.1, y: 0.2, w: 0.3, h: 0.1 }, confidence: 0.9 },
    { box: { x: 0.6, y: 0.6, w: 0.2, h: 0.08 }, confidence: 0.8 }
  ], 1000);
}

test("automatic detection becomes an immutable version zero with stable region ids", () => {
  const v = autoVersion();
  assert.equal(v.id, "v0");
  assert.equal(v.parentId, null);
  assert.equal(v.manual, false);
  assert.equal(v.regions.length, 2);
  assert.equal(v.regions[0].id, "a1");
  assert.equal(v.regions[1].source, "auto");
  assert.equal(mask.classification(v), "auto");
});

test("add, remove and undo create new versions without mutating parents", () => {
  const versions = [autoVersion()];
  const before = JSON.stringify(versions);
  const added = mask.addUserRegion(versions, "v0", { x: 0.15, y: 0.5, w: 0.2, h: 0.1 }, 2000);
  assert.equal(added.version.id, "v1");
  assert.equal(added.version.parentId, "v0");
  assert.equal(added.version.manual, true);
  assert.equal(added.version.regions.length, 3);
  assert.equal(added.version.regions[2].source, "user");
  assert.equal(JSON.stringify(versions), before);
  const removed = mask.removeRegion(added.versions, "v1", "a1", 3000);
  assert.equal(removed.version.id, "v2");
  assert.equal(removed.version.regions.length, 2);
  assert.ok(removed.version.regions.every((r) => r.id !== "a1"));
  assert.equal(added.version.regions.length, 3);
  assert.equal(mask.undoVersion(removed.versions, "v2"), "v1");
  assert.equal(mask.undoVersion(removed.versions, "v0"), "v0");
  assert.equal(JSON.stringify(added.versions), JSON.stringify(added.versions));
  assert.equal(mask.classification(mask.findVersion(removed.versions, "v0")), "auto");
  assert.equal(mask.classification(removed.version), "corrected");
});

test("a rectangle that is removed completely leaves an empty, unconfirmable version", () => {
  const versions = [mask.createAutoVersion([{ box: { x: 0.2, y: 0.2, w: 0.3, h: 0.1 } }], 1000)];
  const next = mask.removeRegion(versions, "v0", "a1", 2000);
  assert.equal(next.version.regions.length, 0);
  assert.equal(mask.hasRegions(next.version), false);
  assert.equal(next.version.manual, true);
  assert.equal(mask.removeRegion(next.versions, next.version.id, "missing", 1), null);
  assert.equal(mask.addUserRegion(versions, "v0", { x: 0.9, y: 0.9, w: 0.001, h: 0.001 }, 1), null);
});

test("point hit-testing returns the region under a finger, topmost first", () => {
  const versions = [autoVersion()];
  const v0 = versions[0];
  assert.equal(mask.findRegionAtPoint(v0, 0.2, 0.25).id, "a1");
  assert.equal(mask.findRegionAtPoint(v0, 0.7, 0.62).id, "a2");
  assert.equal(mask.findRegionAtPoint(v0, 0.5, 0.5), null);
  assert.equal(mask.findRegionAtPoint(v0, NaN, 0.2), null);
  const added = mask.addUserRegion(versions, "v0", { x: 0.2, y: 0.25, w: 0.12, h: 0.04 }, 2);
  assert.equal(mask.findRegionAtPoint(added.version, 0.24, 0.27).id, added.version.regions[2].id);
  const removed = mask.removeRegion(added.versions, added.version.id, "a1", 3);
  assert.equal(mask.findRegionAtPoint(removed.version, 0.15, 0.22), null);
  assert.equal(mask.findRegionAtPoint(removed.version, 0.24, 0.27).source, "user");
});

test("dilation expands a mask by the radius while staying inside bounds", () => {
  const w = 9, h = 9;
  const base = new Uint8Array(w * h);
  base[4 * w + 4] = 1;
  const out = mask.dilateMask(base, w, h, 2);
  let count = 0;
  for (const v of out) count += v;
  assert.equal(count, 25);
  assert.equal(out[4 * w + 2], 1);
  assert.equal(out[4 * w + 7], 0);
  const corner = new Uint8Array(w * h);
  corner[0] = 1;
  const clipped = mask.dilateMask(corner, w, h, 2);
  let cc = 0;
  for (const v of clipped) cc += v;
  assert.equal(cc, 9);
});

test("hole mask uses refined strokes for automatic areas and whole rectangles for user areas", () => {
  const v = mask.createAutoVersion([{ box: { x: 0.25, y: 0.25, w: 0.25, h: 0.25 } }], 1);
  const withUser = mask.addUserRegion([v], "v0", { x: 0.65, y: 0.65, w: 0.1, h: 0.1 }, 2);
  const aw = 40, ah = 40;
  const strokeMask = new Uint8Array(aw * ah);
  strokeMask[12 * aw + 12] = 1;
  const hole = mask.buildHoleMask(withUser.version, { width: 80, height: 80, analysisWidth: aw, analysisHeight: ah, strokeMask });
  // One analysis pixel covers 2x2 original pixels, plus a shadow radius around it.
  const r = mask.shadowPadding(80, 80);
  assert.equal(r, 6);
  assert.equal(hole.autoRefined, 1);
  assert.equal(hole.autoFallback, 0);
  assert.equal(hole.manualRegions, 1);
  assert.equal(hole.mask[24 * 80 + 24], 1);
  // A pixel well outside both regions is untouched.
  assert.equal(hole.mask[5 * 80 + 5], 0);
  // User rectangle interior is filled.
  assert.equal(hole.mask[Math.floor(0.7 * 80) * 80 + Math.floor(0.7 * 80)], 1);
  // The auto region itself is not filled wholesale if no stroke existed there.
  const before = hole.count;
  const emptyStroke = new Uint8Array(aw * ah);
  const fallback = mask.buildHoleMask(v, { width: 80, height: 80, analysisWidth: aw, analysisHeight: ah, strokeMask: emptyStroke });
  assert.equal(fallback.autoFallback, 1);
  assert.ok(fallback.count > before);
});

test("analysis stroke mask maps to full resolution and respects excluded auto regions", () => {
  const v = mask.createAutoVersion([{ box: { x: 0.25, y: 0.25, w: 0.25, h: 0.25 } }], 1);
  const aw = 100, ah = 100;
  const strokeMask = new Uint8Array(aw * ah);
  strokeMask[30 * aw + 30] = 1;
  const full = mask.buildHoleMask(v, { width: 400, height: 400, analysisWidth: aw, analysisHeight: ah, strokeMask });
  const removed = mask.removeRegion([v], "v0", "a1", 2);
  const empty = mask.buildHoleMask(removed.version, { width: 400, height: 400, analysisWidth: aw, analysisHeight: ah, strokeMask });
  assert.ok(full.count > 0);
  assert.equal(empty.count, 0);
  assert.equal(full.mask[120 * 400 + 120], 1);
  assert.equal(full.mask[10 * 400 + 10], 0);
});
