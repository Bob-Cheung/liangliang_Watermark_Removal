const test = require("node:test");
const assert = require("node:assert/strict");
const policy = require("../miniprogram/core/policy");

const P = policy.POLICY;
const valid = () => ({ width: 1024, height: 768, sizeBytes: 1024 * 1024, format: "jpeg" });

test("accepts the documented image boundary exactly", () => {
  assert.deepEqual(policy.validateImage({ width: 4096, height: 64, sizeBytes: P.image.maxBytes, format: "png" }), { ok: true });
  assert.deepEqual(policy.validateImage({ width: 64, height: 4096, sizeBytes: 1, format: "webp" }), { ok: true });
  assert.deepEqual(policy.validateImage(Object.assign(valid(), { format: "JPG" })), { ok: true });
});

test("rejects over-limit, under-limit and unsupported formats before processing", () => {
  assert.equal(policy.validateImage(Object.assign(valid(), { width: 4097 })).errorCode, "IMAGE_DIMENSION_TOO_LARGE");
  assert.equal(policy.validateImage(Object.assign(valid(), { height: 5000 })).errorCode, "IMAGE_DIMENSION_TOO_LARGE");
  assert.equal(policy.validateImage(Object.assign(valid(), { sizeBytes: P.image.maxBytes + 1 })).errorCode, "IMAGE_TOO_LARGE");
  assert.equal(policy.validateImage(Object.assign(valid(), { width: 63 })).errorCode, "IMAGE_TOO_SMALL");
  assert.equal(policy.validateImage(Object.assign(valid(), { format: "gif", sizeBytes: 1 })).errorCode, "UNSUPPORTED_FORMAT");
  assert.equal(policy.validateImage({ width: 0, height: 1, sizeBytes: 1, format: "jpeg" }).ok, false);
});

test("video policy is the accepted short-clip envelope and keeps audio", () => {
  assert.equal(P.video.enabled, true);
  assert.equal(P.video.preserveAudio, true);
  assert.equal(P.video.maxEdge, 1280);
  assert.equal(P.video.minDurationSec, 1);
  assert.equal(P.video.maxDurationSec, 15);
  assert.equal(P.video.maxFps, 30);
  assert.equal(P.video.maxBytes, 60 * 1024 * 1024);
  assert.deepEqual(P.video.formats, ["mp4"]);
  assert.ok(P.image.enabled);
});

test("video validation accepts exact bounds and rejects unsupported clips with stable codes", () => {
  const base = { width: 1280, height: 720, durationSec: 10, sizeBytes: 10 * 1024 * 1024, format: "video/mp4", fps: 30 };
  assert.deepEqual(policy.validateVideo(base), { ok: true });
  assert.deepEqual(policy.validateVideo(Object.assign({}, base, { width: 720, height: 1280, durationSec: 1, sizeBytes: P.video.maxBytes })), { ok: true });
  const code = (patch) => policy.validateVideo(Object.assign({}, base, patch)).errorCode;
  assert.equal(code({ format: "mov" }), "VIDEO_FORMAT_UNSUPPORTED");
  assert.equal(code({ durationSec: 0.9 }), "VIDEO_TOO_SHORT");
  assert.equal(code({ durationSec: 15.1 }), "VIDEO_TOO_LONG");
  assert.equal(code({ sizeBytes: P.video.maxBytes + 1 }), "VIDEO_TOO_LARGE");
  assert.equal(code({ width: 1282, height: 720 }), "VIDEO_DIMENSION_TOO_LARGE");
  assert.equal(code({ width: 1280, height: 62 }), "VIDEO_TOO_SMALL");
  assert.equal(code({ width: 1279, height: 720 }), "VIDEO_ODD_DIMENSIONS");
  assert.equal(code({ fps: 31 }), "VIDEO_FPS_TOO_HIGH");
  assert.equal(policy.validateVideo(Object.assign({}, base, { durationSec: 0 })).errorCode, "VIDEO_DECODE_FAILED");
});

test("policy records the validation boundary", () => {
  assert.equal(P.validation.realDeviceValidated, false);
  assert.match(P.validation.validatedOn, /DevTools/);
  assert.equal(P.limits.workTtlMs, 24 * 60 * 60 * 1000);
  assert.equal(P.limits.summaryTtlMs, 30 * 24 * 60 * 60 * 1000);
  assert.equal(P.diagnostics.defaultEnabled, false);
});

test("minimum base-library comparison works", () => {
  assert.equal(policy.supportsCanvas("3.18.3"), true);
  assert.equal(policy.supportsCanvas("2.16.1"), true);
  assert.equal(policy.supportsCanvas("2.16.0"), false);
  assert.equal(policy.supportsVideo("2.16.1"), true);
  assert.equal(policy.supportsVideo("2.16.0"), false);
});
