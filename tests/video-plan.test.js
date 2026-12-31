const test = require("node:test");
const assert = require("node:assert/strict");
const videoPlan = require("../miniprogram/experimental/video/frame-pipeline");

test("video PoC output is capped at a 720p-class long edge and even dimensions without upscaling", () => {
  assert.deepEqual(videoPlan.fitOutputSize(1280, 720), { width: 1280, height: 720, scale: 1 });
  assert.deepEqual(videoPlan.fitOutputSize(1920, 1080), { width: 1280, height: 720, scale: 0.6666666666666666 });
  assert.deepEqual(videoPlan.fitOutputSize(1080, 1920), { width: 720, height: 1280, scale: 0.6666666666666666 });
  assert.deepEqual(videoPlan.fitOutputSize(641, 361), { width: 640, height: 360, scale: 1 });
  assert.throws(() => videoPlan.fitOutputSize(0, 10), /VIDEO_DIMENSIONS_INVALID/);
});

test("video inspection envelope is an explicit unvalidated PoC limit", () => {
  const limits = videoPlan.VIDEO_POC_LIMITS;
  assert.equal(limits.maxEdge, 1280);
  assert.equal(limits.maxDurationSec, 15);
  assert.equal(limits.minDurationSec, 1);
  assert.deepEqual(videoPlan.validateVideoInspection({ width: 1280, height: 720, duration: 5, sizeBytes: 1000 }), { ok: true });
  assert.equal(videoPlan.validateVideoInspection({ width: 1280, height: 720, duration: 0.5, sizeBytes: 1000 }).errorCode, "VIDEO_TOO_SHORT");
  assert.equal(videoPlan.validateVideoInspection({ width: 1280, height: 720, duration: 16, sizeBytes: 1000 }).errorCode, "VIDEO_TOO_LONG");
  assert.equal(videoPlan.validateVideoInspection({ width: 1920, height: 1080, duration: 5, sizeBytes: 1000 }).errorCode, "VIDEO_DIMENSION_TOO_LARGE");
  assert.equal(videoPlan.validateVideoInspection({ width: 1280, height: 720, duration: 5, sizeBytes: limits.maxBytes + 1 }).errorCode, "VIDEO_TOO_LARGE");
});

test("frame processor reuses an immutable mask across independent frames", () => {
  const width = 64;
  const height = 48;
  const mask = new Uint8Array(width * height);
  for (let y = 30; y < 40; y++) for (let x = 30; x < 42; x++) mask[y * width + x] = 1;
  const originalMask = Uint8Array.from(mask);
  const processor = videoPlan.createFrameProcessor({ width, height, holeMask: mask, relaxIterations: 30 });
  const frames = [];
  for (let f = 0; f < 2; f++) {
    const bytes = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      bytes[i] = 60 + x + f * 10;
      bytes[i + 1] = 80 + y;
      bytes[i + 2] = 90 + f * 5;
      bytes[i + 3] = 255;
      // A bright patch inside the mask must be removed by the shared fill.
      if (x >= 32 && x < 38 && y >= 32 && y < 38) {
        bytes[i] = 250; bytes[i + 1] = 250; bytes[i + 2] = 250;
      }
    }
    frames.push(bytes);
  }
  const output0 = processor.processFrame({ data: frames[0].buffer, width, height });
  const output1 = processor.processFrame({ data: frames[1].buffer, width, height });
  // Original decoder buffers stay untouched.
  assert.equal(frames[0][(35 * width + 35) * 4], 250);
  assert.deepEqual(Array.from(mask), Array.from(originalMask));
  // Mask pixels can be filled; all pixels outside the mask are byte-identical.
  for (let i = 0; i < width * height; i++) {
    if (mask[i]) continue;
    for (let k = 0; k < 4; k++) {
      assert.equal(output0.data[i * 4 + k], frames[0][i * 4 + k]);
      assert.equal(output1.data[i * 4 + k], frames[1][i * 4 + k]);
    }
  }
  assert.notDeepEqual(Array.from(output0.data.slice((35 * width + 35) * 4, (35 * width + 35) * 4 + 3)), Array.from(frames[0].slice((35 * width + 35) * 4, (35 * width + 35) * 4 + 3)));
  assert.notDeepEqual(Array.from(output0.data), Array.from(output1.data));
});

test("frame processor rejects wrong dimensions, buffer sizes and empty masks", () => {
  const mask = new Uint8Array(8 * 8);
  mask[0] = 1;
  const processor = videoPlan.createFrameProcessor({ width: 8, height: 8, holeMask: mask });
  assert.throws(() => processor.processFrame({ data: new ArrayBuffer(8 * 8 * 4), width: 8, height: 7 }), /VIDEO_FRAME_DIMENSIONS_MISMATCH/);
  assert.throws(() => processor.processFrame({ data: new ArrayBuffer(8), width: 8, height: 8 }), /VIDEO_FRAME_BUFFER_INVALID/);
  assert.throws(() => videoPlan.createFrameProcessor({ width: 8, height: 8, holeMask: new Uint8Array(8 * 8) }), /VIDEO_MASK_EMPTY/);
  assert.throws(() => videoPlan.createFrameProcessor({ width: 8, height: 8, holeMask: new Uint8Array(9) }), /VIDEO_MASK_INVALID/);
});
