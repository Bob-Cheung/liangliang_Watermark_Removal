/**
 * Versioned first-release capability profile.
 *
 * Image limits come from the agreed specification. Video is limited to the
 * small real-device PoC envelope accepted by the product owner: short, local,
 * MP4/H.264 clips, with the original audio track preserved. Video is never
 * silently replaced with a cloud path.
 *
 * Only the image flow has been exercised end-to-end in DevTools. The
 * simulator rejects MediaRecorder, so video remains unvalidated on a real
 * Android/iPhone until the user runs it there.
 */

var ONE_HOUR = 60 * 60 * 1000;
var ONE_DAY = 24 * ONE_HOUR;

var POLICY = {
  id: "jingyin-v1-dev-20261231",
  version: "1.1.0",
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
    enabled: true,
    reason: "",
    formats: ["mp4"],
    maxBytes: 60 * 1024 * 1024,
    maxEdge: 1280,
    minEdge: 64,
    minDurationSec: 1,
    maxDurationSec: 15,
    maxFps: 30,
    bitsPerSecond: 3000,
    preserveAudio: true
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
    minimumBaseLibrary: "2.16.1",
    minimumVideoBaseLibrary: "2.16.1",
    videoValidatedOnRealDevice: false
  }
};

function normalizeFormat(format) {
  if (!format) return "";
  var value = String(format).toLowerCase().replace(/^(image|video)\//, "").replace(/^\./, "");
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

function validateVideo(meta, policy) {
  var p = policy || POLICY;
  var width = Number(meta && meta.width);
  var height = Number(meta && meta.height);
  var duration = Number(meta && meta.durationSec);
  var bytes = Number(meta && meta.sizeBytes);
  var fps = Number(meta && meta.fps);
  var format = normalizeFormat(meta && meta.format);
  if (!format || p.video.formats.indexOf(format) === -1) return { ok: false, errorCode: "VIDEO_FORMAT_UNSUPPORTED" };
  if (![width, height, duration, bytes].every(Number.isFinite) || width <= 0 || height <= 0 || duration <= 0 || bytes < 0) {
    return { ok: false, errorCode: "VIDEO_DECODE_FAILED" };
  }
  if (duration < p.video.minDurationSec) return { ok: false, errorCode: "VIDEO_TOO_SHORT" };
  if (duration > p.video.maxDurationSec) return { ok: false, errorCode: "VIDEO_TOO_LONG" };
  if (bytes > p.video.maxBytes) return { ok: false, errorCode: "VIDEO_TOO_LARGE" };
  if (Math.max(width, height) > p.video.maxEdge) return { ok: false, errorCode: "VIDEO_DIMENSION_TOO_LARGE" };
  if (Math.min(width, height) < p.video.minEdge) return { ok: false, errorCode: "VIDEO_TOO_SMALL" };
  if (width % 2 !== 0 || height % 2 !== 0) return { ok: false, errorCode: "VIDEO_ODD_DIMENSIONS" };
  if (Number.isFinite(fps) && fps > p.video.maxFps) return { ok: false, errorCode: "VIDEO_FPS_TOO_HIGH" };
  return { ok: true };
}

function supportsVideo(sdkVersion) {
  if (!sdkVersion) return true;
  return compareVersion(sdkVersion, POLICY.validation.minimumVideoBaseLibrary) >= 0;
}

module.exports = {
  POLICY: POLICY,
  normalizeFormat: normalizeFormat,
  compareVersion: compareVersion,
  validateImage: validateImage,
  validateVideo: validateVideo,
  supportsCanvas: supportsCanvas,
  supportsVideo: supportsVideo
};
