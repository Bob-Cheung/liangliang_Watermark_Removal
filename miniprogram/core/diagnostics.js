/**
 * Allow-listed anonymous diagnostics.
 *
 * Only fixed event names and the fields agreed for anonymous device/version,
 * stage duration, error code and success/failure may leave the device. No
 * buffers, file references, dimensions, masks, watermark positions or
 * free-form text are accepted here.
 */

var EVENT_NAMES = [
  "detect_ok",
  "detect_empty",
  "detect_error",
  "repair_ok",
  "repair_error",
  "save_ok",
  "save_error",
  "cancel",
  "interrupt"
];

var ALLOWED_FIELDS = [
  "event",
  "stage",
  "durationMs",
  "errorCode",
  "ok",
  "deviceBrand",
  "deviceModel",
  "system",
  "platform",
  "wechatVersion",
  "sdkVersion",
  "appVersion"
];

var STAGES = ["select", "validate", "detect", "repair", "export", "album", "task"];

function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  var text = value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (text.length > maxLength) text = text.slice(0, maxLength);
  // Version strings and device models should never contain URL or path-like
  // fragments. Reject them instead of attempting to redact after the fact.
  if (/[\\/]|https?:\/\//i.test(text)) return "";
  return text;
}

/**
 * Return a fresh object containing only approved fields, or null when the
 * input has no known event name.
 */
function sanitizeDiagnosticEvent(input) {
  if (!input || typeof input !== "object") return null;
  if (EVENT_NAMES.indexOf(input.event) === -1) return null;
  var out = { event: input.event };
  if (STAGES.indexOf(input.stage) !== -1) out.stage = input.stage;
  if (Number.isFinite(Number(input.durationMs)) && Number(input.durationMs) >= 0) {
    out.durationMs = Math.round(Number(input.durationMs));
  }
  if (typeof input.errorCode === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(input.errorCode)) {
    out.errorCode = input.errorCode;
  }
  if (typeof input.ok === "boolean") out.ok = input.ok;
  var textFields = [
    ["deviceBrand", 40],
    ["deviceModel", 80],
    ["system", 40],
    ["platform", 24],
    ["wechatVersion", 40],
    ["sdkVersion", 40],
    ["appVersion", 40]
  ];
  for (var i = 0; i < textFields.length; i++) {
    var key = textFields[i][0];
    if (input[key] !== undefined) {
      var cleaned = cleanText(input[key], textFields[i][1]);
      if (cleaned) out[key] = cleaned;
    }
  }
  return out;
}

function isAllowedField(key) {
  return ALLOWED_FIELDS.indexOf(key) !== -1;
}

function containsForbiddenValue(value) {
  if (typeof value === "string") {
    return /wxfile:|https?:\/\/|\.(jpg|jpeg|png|webp|mp4|mov)\b/i.test(value);
  }
  return false;
}

module.exports = {
  EVENT_NAMES: EVENT_NAMES,
  ALLOWED_FIELDS: ALLOWED_FIELDS,
  STAGES: STAGES,
  sanitizeDiagnosticEvent: sanitizeDiagnosticEvent,
  isAllowedField: isAllowedField,
  containsForbiddenValue: containsForbiddenValue
};
