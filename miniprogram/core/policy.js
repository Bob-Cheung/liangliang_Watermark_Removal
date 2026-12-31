/**
 * Versioned first-release capability profile.
 *
 * The image format and size limits come from the agreed specification. The
 * current release has only been exercised in the logged-in WeChat DevTools
 * simulator; no physical Android or iPhone was available in this environment.
 * Video is explicitly deferred, not silently replaced with a cloud path.
 */

var ONE_HOUR = 60 * 60 * 1000;
var ONE_DAY = 24 * ONE_HOUR;

var POLICY = {
  id: "jingyin-v1-dev-20261230",
  version: "1.0.0",
  productName: "净印",
  rightsAckVersion: "2026-12-30-v1",
  image: {
    enabled: true,
    maxBytes: 20 * 1024 * 1024,
    maxEdge: 4096,
    minEdge: 64,
    formats: ["jpeg", "jpg", "png", "webp"],
    outputFormat: "png"
  },
  video: {
    enabled: false,
    reason: "VIDEO_DEFERRED"
  },
  detector: {
    version: "local-detector-1.0.0",
    analysisEdge: 1024
  },
  inpainter: {
    version: "local-diffusion-1.0.0",
    relaxIterations: 140
  },
  limits: {
    workTtlMs: ONE_DAY,
    summaryTtlMs: 30 * ONE_DAY,
    maxRepairAreaRatio: 0.2
  },
  diagnostics: {
    defaultEnabled: false,
    endpoint: "",
    queueTtlMs: 7 * ONE_DAY,
    maxQueue: 60
  },
  validation: {
    validatedOn: "WeChat DevTools 2.02.2612020 / base library 3.18.3 / Windows simulator",
    realDeviceValidated: false,
    minimumBaseLibrary: "2.16.1"
  }
};

function normalizeFormat(format) {
  if (!format) return "";
  var value = String(format).toLowerCase().replace(/^image\//, "").replace(/^\./, "");
  if (value === "jpg") return "jpeg";
  return value;
}

function compareVersion(a, b) {
  var pa = String(a || "0").split(".").map(Number);
  var pb = String(b || "0").split(".").map(Number);
  for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
    var va = pa[i] || 0;
    var vb = pb[i] || 0;
    if (va !== vb) return va < vb ? -1 : 1;
  }
  return 0;
}

/**
 * Validate already-inspected image metadata, never a filename.
 * @returns {{ok:boolean,errorCode?:string}}
 */
function validateImage(meta, policy) {
  var p = policy || POLICY;
  var width = Number(meta && meta.width);
  var height = Number(meta && meta.height);
  var bytes = Number(meta && meta.sizeBytes);
  var format = normalizeFormat(meta && meta.format);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || !Number.isFinite(bytes) || bytes < 0) {
    return { ok: false, errorCode: "DETECTION_FAILED" };
  }
  if (format && p.image.formats.indexOf(format) === -1) {
    return { ok: false, errorCode: "UNSUPPORTED_FORMAT" };
  }
  if (!format) return { ok: false, errorCode: "UNSUPPORTED_FORMAT" };
  if (Math.min(width, height) < p.image.minEdge) return { ok: false, errorCode: "IMAGE_TOO_SMALL" };
  if (Math.max(width, height) > p.image.maxEdge) return { ok: false, errorCode: "IMAGE_DIMENSION_TOO_LARGE" };
  if (bytes > p.image.maxBytes) return { ok: false, errorCode: "IMAGE_TOO_LARGE" };
  return { ok: true };
}

function supportsCanvas(sdkVersion) {
  if (!sdkVersion) return true;
  return compareVersion(sdkVersion, POLICY.validation.minimumBaseLibrary) >= 0;
}

module.exports = {
  POLICY: POLICY,
  normalizeFormat: normalizeFormat,
  compareVersion: compareVersion,
  validateImage: validateImage,
  supportsCanvas: supportsCanvas
};
