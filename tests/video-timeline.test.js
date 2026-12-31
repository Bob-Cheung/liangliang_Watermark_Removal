const test = require("node:test");
const assert = require("node:assert/strict");
const timeline = require("../miniprogram/core/video-timeline");
const mask = require("../miniprogram/core/mask");

const topLeft = { x: 0.04, y: 0.05, w: 0.16, h: 0.08 };
const bottomRight = { x: 0.78, y: 0.84, w: 0.16, h: 0.08 };

test("reference sampling covers first/middle and the final moments of a 15s clip", () => {
  const times = timeline.sampleTimes(15);
  assert.equal(times.length, 16);
  assert.equal(times[0], 0);
  assert.equal(times[14], 14);
  assert.equal(times[15], 14.85);
  assert.deepEqual(times, times.slice().sort((a, b) => a - b));
  assert.deepEqual(timeline.sampleTimes(1), [0, 0.85]);
  assert.deepEqual(timeline.sampleTimes(0), [0]);
});

test("timed regions use half-open intervals and legacy regions default to the whole clip", () => {
  assert.equal(timeline.isRegionActiveAt({ startSec: 0, endSec: 5 }, 0, 15), true);
  assert.equal(timeline.isRegionActiveAt({ startSec: 0, endSec: 5 }, 4.99, 15), true);
  assert.equal(timeline.isRegionActiveAt({ startSec: 0, endSec: 5 }, 5, 15), false);
  assert.equal(timeline.isRegionActiveAt({ startSec: 10, endSec: 15 }, 9.99, 15), false);
  assert.equal(timeline.isRegionActiveAt({ startSec: 10, endSec: 15 }, 10, 15), true);
  assert.equal(timeline.isRegionActiveAt({}, 7, 15), true);
  assert.deepEqual(timeline.regionRange({ startSec: 20, endSec: 30 }, 15), { startSec: 15, endSec: 15 });
});

test("detections in first-five and last-five samples become two timed regions, not a whole-clip mask", () => {
  const times = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 14.85];
  const samples = times.map((timeSec, index) => {
    const regions = [];
    if (index <= 4) regions.push({ box: Object.assign({}, topLeft), confidence: 0.8 });
    if (index >= 10) regions.push({ box: Object.assign({}, bottomRight), confidence: 0.7 });
    return { timeSec, regions };
  });
  const result = timeline.inferTimedRegions(samples, 15);
  assert.equal(result.length, 2);
  assert.deepEqual(result.map((r) => r.box), [topLeft, bottomRight]);
  assert.deepEqual(result.map((r) => [r.startSec, r.endSec]), [[0, 5], [9, 15]]);
});

test("detection boxes with small jitter merge and stable noise does not invent a region", () => {
  const samples = [
    { timeSec: 0, regions: [] },
    { timeSec: 1, regions: [{ box: topLeft }] },
    { timeSec: 2, regions: [{ box: { x: topLeft.x + 0.003, y: topLeft.y, w: topLeft.w, h: topLeft.h } }] },
    { timeSec: 3, regions: [] }
  ];
  const result = timeline.inferTimedRegions(samples, 4);
  assert.equal(result.length, 1);
  assert.equal(result[0].startSec, 0);
  assert.ok(result[0].endSec >= 2);
  assert.ok(result[0].endSec <= 4);
  assert.deepEqual(timeline.inferTimedRegions([{ timeSec: 0, regions: [] }], 15), []);
});

test("time edits create new immutable versions and invalid ranges are rejected", () => {
  let v0 = mask.createAutoVersion([{ box: topLeft, startSec: 0, endSec: 5 }], 1);
  let versions = [v0];
  let added = mask.addUserRegion(versions, "v0", bottomRight, 2, { startSec: 10, endSec: 15 });
  assert.deepEqual(added.version.regions[0].startSec, 0);
  assert.deepEqual([added.version.regions[1].startSec, added.version.regions[1].endSec], [10, 15]);
  versions = added.versions;
  let updated = mask.updateRegionTimeRange(versions, added.version.id, added.version.regions[1].id, 11, 14.5, 3);
  assert.equal(updated.version.parentId, added.version.id);
  assert.equal(updated.version.change, "user-time");
  assert.equal(updated.version.regions[1].startSec, 11);
  assert.equal(versions[1].regions[1].startSec, 10, "parent version must not mutate");
  assert.equal(mask.updateRegionTimeRange(updated.versions, updated.version.id, added.version.regions[1].id, 12, 12, 4), null);
  assert.equal(mask.addUserRegion(updated.versions, updated.version.id, bottomRight, 5, { startSec: -1, endSec: 2 }), null);
});

test("timed hole masks cover only their interval and omit the clean gap", () => {
  const width = 64, height = 48;
  const version = {
    regions: [
      { id: "a1", source: "auto", x: 0.05, y: 0.05, w: 0.15, h: 0.1, startSec: 0, endSec: 5 },
      { id: "a2", source: "auto", x: 0.78, y: 0.8, w: 0.15, h: 0.1, startSec: 9, endSec: 15 }
    ]
  };
  const result = mask.buildTimedHoleMasks(version, { width, height, analysisWidth: 0, analysisHeight: 0, strokeMask: null }, 15);
  assert.equal(result.segments.length, 2);
  assert.deepEqual(result.segments.map((s) => [s.startSec, s.endSec]), [[0, 5], [9, 15]]);
  assert.deepEqual(result.segments.map((s) => s.regionIds), [["a1"], ["a2"]]);
  const first = result.segments[0], second = result.segments[1];
  assert.ok(first.count > 0 && second.count > 0);
  assert.notDeepEqual(Buffer.from(first.mask), Buffer.from(second.mask));
  // No pixels are marked in the clean gap by construction (no third segment).
  assert.equal(result.segments.some((s) => s.startSec < 9 && s.endSec > 5), false);
});
