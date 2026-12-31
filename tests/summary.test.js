const test = require("node:test");
const assert = require("node:assert/strict");
const summary = require("../miniprogram/core/summary");
const { POLICY } = require("../miniprogram/core/policy");

function task(now) {
  return {
    id: "t-local-1",
    createdAt: now - 5000,
    expiresAt: now + 100000,
    classification: "corrected",
    elapsedMs: 678,
    errorCode: "",
    media: {
      type: "image",
      width: 1280,
      height: 853,
      sizeBytes: 123456,
      format: "jpeg",
      sourcePath: "/hidden/user/private-64288.jpg",
      filename: "secret-family-photo.jpg"
    },
    masks: [{ id: "v0", regions: [{ x: 0.9, y: 0.9, w: 0.09, h: 0.05 }] }],
    output: { path: "/hidden/result.png" },
    watermarkText: "hidden overlay",
    thumbnail: "data:image/png;base64,AAAA"
  };
}

test("summary is allow-listed and contains no image, path, name, mask or watermark position", () => {
  const now = 1800000000000;
  const s = summary.buildSummary(task(now), "saved", now, POLICY);
  assert.deepEqual(Object.keys(s).sort(), summary.SUMMARY_FIELDS.slice().sort());
  assert.equal(s.outcome, "saved");
  assert.equal(s.classification, "corrected");
  assert.equal(s.width, 1280);
  assert.equal(s.sizeBytes, 123456);
  assert.equal(s.elapsedMs, 678);
  assert.equal(s.expiresAt, now + POLICY.limits.summaryTtlMs);
  const serialized = JSON.stringify(s);
  assert.equal(serialized.includes("secret-family-photo"), false);
  assert.equal(serialized.includes("hidden"), false);
  assert.equal(serialized.includes("/hidden"), false);
  assert.equal(serialized.includes("base64"), false);
  assert.equal(serialized.includes("mask"), false);
});

test("sanitize drops any extra fields read from old or tampered state", () => {
  const dirty = Object.assign(summary.buildSummary(task(1), "saved", 1, POLICY), {
    thumbnail: "x", path: "/hidden", mask: [1, 2], watermark: "abc", filename: "x.jpg"
  });
  const clean = summary.sanitizeSummary(dirty);
  assert.deepEqual(Object.keys(clean).sort(), summary.SUMMARY_FIELDS.slice().sort());
  assert.equal(clean.thumbnail, undefined);
  assert.equal(clean.path, undefined);
  assert.equal(clean.watermark, undefined);
});

test("outcome and classification values are normalized", () => {
  const s = summary.buildSummary(Object.assign(task(1), { classification: "auto" }), "something-else", 5, POLICY);
  assert.equal(s.outcome, "abandoned");
  assert.equal(s.classification, "auto");
  assert.equal(summary.outcomeText(Object.assign({}, s, { outcome: "saved", classification: "auto" })), "已保存 · 自动修复");
  assert.equal(summary.outcomeText(Object.assign({}, s, { outcome: "saved", classification: "corrected" })), "已保存 · 人工修正");
});

test("pruning removes expired summaries at the 30-day boundary and sorts newest first", () => {
  const now = 5000000000000;
  const live = summary.buildSummary(task(now), "saved", now, POLICY);
  const old = Object.assign({}, live, { id: "old", finishedAt: 1, expiresAt: now });
  const newer = Object.assign({}, live, { id: "newer", finishedAt: now + 10, expiresAt: now + 20 });
  const list = summary.pruneSummaries([old, live, newer], now);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, "newer");
  assert.equal(list.some((x) => x.id === "old"), false);
  assert.ok(list.every((x) => x.expiresAt > now));
});

test("video summaries keep the media type while dropping every media/private field", () => {
  const now = 1800000000000;
  const t = task(now);
  t.media.type = "video";
  t.media.format = "mp4";
  t.media.sourcePath = "/hidden/source-video.mp4";
  const s = summary.buildSummary(t, "saved", now, POLICY);
  assert.equal(s.mediaType, "video");
  assert.equal(s.format, "mp4");
  assert.equal(JSON.stringify(s).includes("source-video"), false);
  assert.equal(summary.sanitizeSummary(s).mediaType, "video");
  assert.equal(summary.sanitizeSummary(Object.assign({}, s, { mediaType: "anything" })).mediaType, "image");
});
