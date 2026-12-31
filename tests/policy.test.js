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

test("video is deferred and never enabled implicitly", () => {
  assert.equal(P.video.enabled, false);
  assert.equal(P.video.reason, "VIDEO_DEFERRED");
  assert.ok(P.image.enabled);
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
});
