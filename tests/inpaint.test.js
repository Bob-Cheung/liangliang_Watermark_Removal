const test = require("node:test");
const assert = require("node:assert/strict");
const detector = require("../miniprogram/core/detector");
const maskCore = require("../miniprogram/core/mask");
const { inpaintImage, inpaintSync } = require("../miniprogram/core/inpaint");
const h = require("./helpers/images");

const samples = h.loadBenchmark();

function prepare(sample) {
  const analysis = h.analysisPixels(sample.rgba, sample.width, sample.height, 1024);
  const detected = detector.analyzeRgba(analysis.rgba, analysis.width, analysis.height, { includeMask: true });
  const version = maskCore.createAutoVersion(detected.regions, 1000);
  return maskCore.buildHoleMask(version, {
    width: sample.width,
    height: sample.height,
    analysisWidth: analysis.width,
    analysisHeight: analysis.height,
    strokeMask: detected.strokeMask
  });
}

test("the pure inpaint generator reports progress and finishes with stats", () => {
  const rgba = new Uint8ClampedArray(40 * 32 * 4).fill(128);
  const iterator = inpaintImage(rgba, 40, 32, [{ x: 0.25, y: 0.25, w: 0.25, h: 0.25 }], { relaxIterations: 5, reportEvery: 1 });
  const stages = [];
  let next = iterator.next();
  while (!next.done) {
    stages.push(next.value);
    next = iterator.next();
  }
  assert.ok(stages.length >= 2);
  assert.equal(stages[0].stage, "prepare");
  assert.equal(stages[stages.length - 1].stage, "finish");
  assert.equal(stages[stages.length - 1].progress, 1);
  assert.equal(next.value.method, "edge-aware-diffusion");
  assert.ok(next.value.filledPixels > 0);
});

test("pixels outside the selected mask are bit-identical while the hole is restored", () => {
  for (const sample of samples.filter((s) => s.id !== "ridge_clean_control")) {
    for (const s of [Object.assign({}, sample, { rgba: Buffer.from(sample.rgba) })]) {
      const input = Buffer.from(s.rgba);
      const hole = prepare(s);
      assert.ok(hole.count > 0, s.id);
      const stats = inpaintSync(s.rgba, s.width, s.height, [], { holeMask: hole.mask }).stats;
      assert.equal(stats.filledPixels, hole.count);
      for (let i = 0; i < hole.mask.length; i++) {
        if (hole.mask[i]) continue;
        for (let k = 0; k < 4; k++) assert.equal(s.rgba[i * 4 + k], input[i * 4 + k], s.id + " outside changed at " + i);
      }
      const before = h.meanAbsErrorInMask(input, s.cleanRgba, hole.mask);
      const after = h.meanAbsErrorInMask(s.rgba, s.cleanRgba, hole.mask);
      assert.ok(after < before * 0.35, s.id + " restoration did not improve: " + after + " vs " + before);
      assert.ok(after < 8, s.id + " restored-region error too high: " + after);
    }
  }
});

test("repair is deterministic and does not spread outside a manually selected rectangle", () => {
  const sample = samples.find((s) => s.id === "ridge_text");
  const hole = prepare(sample);
  const runA = Buffer.from(sample.rgba);
  const runB = Buffer.from(sample.rgba);
  inpaintSync(runA, sample.width, sample.height, [], { holeMask: hole.mask });
  inpaintSync(runB, sample.width, sample.height, [], { holeMask: hole.mask });
  assert.deepEqual(runA, runB);

  const width = 48, height = 32;
  const gradient = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    gradient[i] = 20 + x * 4;
    gradient[i + 1] = 30 + y * 5;
    gradient[i + 2] = 80;
    gradient[i + 3] = 255;
  }
  const input = Uint8ClampedArray.from(gradient);
  const rect = { x: 16 / width, y: 10 / height, w: 16 / width, h: 10 / height };
  inpaintSync(gradient, width, height, [rect], { relaxIterations: 100 });
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    const inside = x >= 16 && x < 32 && y >= 10 && y < 20;
    if (!inside) assert.deepEqual(Array.from(gradient.slice(i, i + 4)), Array.from(input.slice(i, i + 4)));
    else {
      assert.ok(Math.abs(gradient[i] - input[i]) < 12, "red gradient not preserved at " + x + "," + y);
      assert.ok(Math.abs(gradient[i + 1] - input[i + 1]) < 12, "green gradient not preserved at " + x + "," + y);
    }
  }
});

test("a completely masked image is rejected rather than reported as success", () => {
  const rgba = new Uint8ClampedArray(16 * 16 * 4).fill(100);
  assert.throws(
    () => inpaintSync(rgba, 16, 16, [{ x: 0, y: 0, w: 1, h: 1 }]),
    (error) => error.code === "MASK_HAS_NO_KNOWN_BOUNDARY"
  );
});

test("empty masks are a safe no-op", () => {
  const rgba = Uint8ClampedArray.from([1, 2, 3, 4]);
  const result = inpaintSync(rgba, 1, 1, []);
  assert.equal(result.stats.filledPixels, 0);
  assert.deepEqual(Array.from(rgba), [1, 2, 3, 4]);
});

test("two far-apart watermark regions are handled as separate local groups", () => {
  const sample = samples.find((s) => s.id === "atelier_multi");
  const hole = prepare(sample);
  const rgba = Buffer.from(sample.rgba);
  const stats = inpaintSync(rgba, sample.width, sample.height, [], { holeMask: hole.mask }).stats;
  assert.equal(stats.groups, 2);
});
