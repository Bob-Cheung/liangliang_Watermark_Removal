const test = require("node:test");
const assert = require("node:assert/strict");
const diag = require("../miniprogram/core/diagnostics");

test("diagnostics accepts only the fixed event names and the agreed fields", () => {
  const out = diag.sanitizeDiagnosticEvent({
    event: "repair_ok",
    stage: "repair",
    durationMs: 123.4,
    ok: true,
    deviceBrand: "Example",
    deviceModel: "Phone 1",
    system: "iOS 18",
    platform: "ios",
    wechatVersion: "8.0.60",
    sdkVersion: "3.18.3",
    appVersion: "1.0.0"
  });
  assert.deepEqual(out, {
    event: "repair_ok",
    stage: "repair",
    durationMs: 123,
    ok: true,
    deviceBrand: "Example",
    deviceModel: "Phone 1",
    system: "iOS 18",
    platform: "ios",
    wechatVersion: "8.0.60",
    sdkVersion: "3.18.3",
    appVersion: "1.0.0"
  });
  for (const key of Object.keys(out)) assert.equal(diag.isAllowedField(key), true);
});

test("media, masks, paths, watermarks, free text and unknown events can never enter an event", () => {
  assert.equal(diag.sanitizeDiagnosticEvent({ event: "identify_user", ok: true }), null);
  assert.equal(diag.sanitizeDiagnosticEvent({ event: "detect_ok", filename: "photo.jpg", mask: [1], watermark: "abc" }).filename, undefined);
  const out = diag.sanitizeDiagnosticEvent({
    event: "detect_error",
    errorCode: "DETECTION_FAILED",
    durationMs: 50,
    ok: false,
    stage: "detect",
    imageData: "AAAA",
    thumbnail: "data:image/png;base64,AAAA",
    sourcePath: "http://usr/workspace/t1/source.jpg",
    watermarkBoxes: [{ x: 0.2, y: 0.3 }],
    mask: { width: 10 },
    deviceModel: "/Users/me/photo.jpg",
    system: "http://example.test/leak",
    appVersion: "1.0.0\nfree text"
  });
  assert.deepEqual(Object.keys(out).sort(), ["appVersion", "durationMs", "errorCode", "event", "ok", "stage"]);
  assert.equal(diag.containsForbiddenValue(out.deviceModel || ""), false);
  assert.equal(out.system, undefined);
});

test("invalid field types and negative durations are dropped, not passed through", () => {
  const out = diag.sanitizeDiagnosticEvent({ event: "cancel", durationMs: -1, ok: "yes", errorCode: "not a code", stage: "made-up" });
  assert.deepEqual(out, { event: "cancel" });
  assert.equal(diag.sanitizeDiagnosticEvent({ event: "repair_ok", durationMs: "100" }).durationMs, 100);
});
