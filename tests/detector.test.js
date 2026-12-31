const test = require("node:test");
const assert = require("node:assert/strict");
const detector = require("../miniprogram/core/detector");
const h = require("./helpers/images");

const samples = h.loadBenchmark();

function detect(sample, includeMask) {
  const analysis = h.analysisPixels(sample.rgba, sample.width, sample.height, 1024);
  const before = Buffer.from(analysis.rgba);
  const result = detector.analyzeRgba(analysis.rgba, analysis.width, analysis.height, { includeMask: !!includeMask });
  assert.deepEqual(Buffer.from(analysis.rgba), before, "detector must never mutate the source pixels");
  return { result, analysis };
}

test("finds every owned watermarked benchmark sample and leaves the clean control empty", () => {
  for (const sample of samples) {
    const { result } = detect(sample);
    if (sample.id === "ridge_clean_control") {
      assert.equal(result.regions.length, 0, sample.id);
      continue;
    }
    if (sample.id === "atelier_multi") assert.equal(result.regions.length, 2, sample.id);
    else assert.ok(result.regions.length >= 1, sample.id);
    for (const region of result.regions) {
      assert.ok(region.confidence >= detector.DEFAULTS.scoreThreshold, "confidence for " + sample.id);
      for (const v of [region.box.x, region.box.y, region.box.w, region.box.h]) assert.ok(Number.isFinite(v));
      assert.ok(region.box.w > 0 && region.box.h > 0);
    }
  }
});

test("automatic boxes cover their owned ground-truth boxes with a useful overlap", () => {
  for (const sample of samples) {
    const { result } = detect(sample);
    const truth = h.normalizedTruthBoxes(sample);
    for (const target of truth) {
      const best = Math.max.apply(null, result.regions.map((r) => h.iou(r.box, target)).concat([0]));
      assert.ok(best >= 0.6, sample.id + " IoU was " + best.toFixed(3));
    }
  }
});

test("an analysis-resolution stroke map is returned only on request", () => {
  const sample = samples.find((s) => s.id === "ridge_text");
  const without = detect(sample, false).result;
  const withMask = detect(sample, true);
  assert.equal(without.strokeMask, undefined);
  assert.ok(withMask.result.strokeMask instanceof Uint8Array);
  assert.equal(withMask.result.strokeMask.length, withMask.analysis.width * withMask.analysis.height);
  assert.ok(withMask.result.strokeMask.some((v) => v === 1));
  assert.equal(withMask.result.maskWidth, withMask.analysis.width);
});

test("an empty or tiny image is a safe no-op, not a crash", () => {
  assert.deepEqual(detector.analyzeRgba(new Uint8Array(0), 0, 0).regions, []);
  assert.deepEqual(detector.analyzeRgba(new Uint8Array(24), 3, 2).regions, []);
  const white = new Uint8Array(64 * 64 * 4).fill(255);
  assert.equal(detector.analyzeRgba(white, 64, 64).regions.length, 0);
});

test("detection is deterministic", () => {
  const sample = samples.find((s) => s.id === "atelier_multi");
  const a = detect(sample, true).result;
  const b = detect(sample, true).result;
  assert.deepEqual(a.regions, b.regions);
  assert.deepEqual(Array.from(a.strokeMask), Array.from(b.strokeMask));
});
