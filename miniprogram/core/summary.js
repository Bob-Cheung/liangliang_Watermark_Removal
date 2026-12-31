/**
 * Build the only task record allowed to remain after working images are
 * deleted: a small, image-free summary. No media, paths, names, masks,
 * dimensions of regions, watermark positions or free-form errors enter here.
 */

var errors = require("./errors");

var SUMMARY_FIELDS = [
  "id",
  "createdAt",
  "finishedAt",
  "expiresAt",
  "mediaType",
  "width",
  "height",
  "sizeBytes",
  "format",
  "elapsedMs",
  "outcome",
  "classification",
  "errorCode"
];

var OUTCOMES = ["saved", "cancelled", "abandoned", "expired"];

function safeNumber(value) {
  var n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

/**
 * @param {object} task
 * @param {"saved"|"cancelled"|"abandoned"|"expired"} outcome
 * @param {number} now
 * @param {object} policy
 */
function buildSummary(task, outcome, now, policy) {
  var media = task.media || {};
  var chosenOutcome = OUTCOMES.indexOf(outcome) === -1 ? "abandoned" : outcome;
  return {
    id: String(task.id || "task"),
    createdAt: safeNumber(task.createdAt),
    finishedAt: safeNumber(now),
    expiresAt: safeNumber(now) + policy.limits.summaryTtlMs,
    mediaType: media.type === "video" ? "video" : "image",
    width: safeNumber(media.width),
    height: safeNumber(media.height),
    sizeBytes: safeNumber(media.sizeBytes),
    format: String(media.format || ""),
    elapsedMs: safeNumber(task.elapsedMs || task.workMs || 0),
    outcome: chosenOutcome,
    classification: task.classification === "corrected" ? "corrected" : "auto",
    errorCode: task.errorCode ? errors.normalizeErrorCode(task.errorCode) : ""
  };
}

/** Defensive allow-list filter for summaries read from anywhere. */
function sanitizeSummary(raw) {
  var input = raw && typeof raw === "object" ? raw : {};
  var output = {};
  for (var i = 0; i < SUMMARY_FIELDS.length; i++) {
    var key = SUMMARY_FIELDS[i];
    if (Object.prototype.hasOwnProperty.call(input, key)) output[key] = input[key];
  }
  if (OUTCOMES.indexOf(output.outcome) === -1) output.outcome = "abandoned";
  if (output.classification !== "corrected") output.classification = "auto";
  output.mediaType = output.mediaType === "video" ? "video" : "image";
  return output;
}

function pruneSummaries(list, now) {
  var output = [];
  for (var i = 0; i < (list || []).length; i++) {
    var item = list[i];
    if (!item || safeNumber(item.expiresAt) <= now) continue;
    output.push(sanitizeSummary(item));
  }
  output.sort(function (a, b) { return safeNumber(b.finishedAt) - safeNumber(a.finishedAt); });
  return output;
}

function outcomeText(summary) {
  if (summary.outcome === "saved") return summary.classification === "corrected" ? "已保存 · 人工修正" : "已保存 · 自动修复";
  if (summary.outcome === "cancelled") return "已取消";
  if (summary.outcome === "expired") return "已过期清理";
  return "已放弃";
}

module.exports = {
  SUMMARY_FIELDS: SUMMARY_FIELDS,
  OUTCOMES: OUTCOMES,
  buildSummary: buildSummary,
  sanitizeSummary: sanitizeSummary,
  pruneSummaries: pruneSummaries,
  outcomeText: outcomeText
};
