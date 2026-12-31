/**
 * Platform-independent video frame planning helpers used by the gated video
 * service. The UI only enables video on a compatible real device; DevTools is
 * explicitly gated because its MediaRecorder is a debug stub.
 *
 * A real-device PoC must still prove VideoDecoder RGBA output, MediaRecorder
 * frame pacing and MediaContainer audio merging. The pure helpers here are
 * covered by tests even though real encoding is not yet validated.
 */

var inpaint = require("../../core/inpaint");

var VIDEO_POC_LIMITS = {
  // Long-edge cap equivalent to a 720p class landscape frame (1280x720).
  // Portrait keeps the same long-edge budget, yielding 720x1280.
  maxEdge: 1280,
  maxFps: 30,
  maxDurationSec: 15,
  maxBytes: 60 * 1024 * 1024,
  minDurationSec: 1
};

function evenize(value) {
  var rounded = Math.round(value);
  return rounded % 2 ? rounded - 1 : rounded;
}

function fitOutputSize(width, height, maxEdge) {
  var w = Number(width);
  var h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    throw new Error("VIDEO_DIMENSIONS_INVALID");
  }
  var cap = typeof maxEdge === "number" && maxEdge > 0 ? maxEdge : VIDEO_POC_LIMITS.maxEdge;
  var scale = Math.min(1, cap / Math.max(w, h));
  var outW = Math.max(2, evenize(w * scale));
  var outH = Math.max(2, evenize(h * scale));
  return { width: outW, height: outH, scale: scale };
}

function validateVideoInspection(info, limits) {
  var cap = limits || VIDEO_POC_LIMITS;
  var width = Number(info && info.width);
  var height = Number(info && info.height);
  var duration = Number(info && info.duration);
  var bytes = Number(info && info.sizeBytes);
  if (![width, height, duration, bytes].every(Number.isFinite) || width <= 0 || height <= 0) {
    return { ok: false, errorCode: "UNSUPPORTED_FORMAT" };
  }
  if (duration < cap.minDurationSec) return { ok: false, errorCode: "VIDEO_TOO_SHORT" };
  if (duration > cap.maxDurationSec) return { ok: false, errorCode: "VIDEO_TOO_LONG" };
  if (Math.max(width, height) > cap.maxEdge) return { ok: false, errorCode: "VIDEO_DIMENSION_TOO_LARGE" };
  if (bytes > cap.maxBytes) return { ok: false, errorCode: "VIDEO_TOO_LARGE" };
  return { ok: true };
}

function frameView(frame) {
  if (!frame || !frame.data) return null;
  if (frame.data instanceof ArrayBuffer) return new Uint8ClampedArray(frame.data);
  if (ArrayBuffer.isView(frame.data)) {
    return new Uint8ClampedArray(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength);
  }
  return null;
}

/**
 * Returns a reusable processor for decoded frames at a fixed resolution.
 * Each call copies the frame before writing, writes only inside holeMask, and
 * leaves the mask and the decoder's original buffer untouched.
 */
function createFrameProcessor(options) {
  var width = Number(options && options.width);
  var height = Number(options && options.height);
  var relaxIterations = Number(options && options.relaxIterations) || 140;
  var sourceMask = options && options.holeMask;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error("VIDEO_DIMENSIONS_INVALID");
  }
  if (!sourceMask || sourceMask.length !== width * height) {
    throw new Error("VIDEO_MASK_INVALID");
  }
  var mask = Uint8Array.from(sourceMask);
  var holes = 0;
  for (var i = 0; i < mask.length; i++) if (mask[i]) holes++;
  if (!holes) throw new Error("VIDEO_MASK_EMPTY");
  return {
    width: width,
    height: height,
    holePixels: holes,
    processFrame: function (frame) {
      if (!frame || frame.width !== width || frame.height !== height) {
        throw new Error("VIDEO_FRAME_DIMENSIONS_MISMATCH");
      }
      var view = frameView(frame);
      if (!view || view.length !== width * height * 4) {
        throw new Error("VIDEO_FRAME_BUFFER_INVALID");
      }
      var rgba = new Uint8ClampedArray(view);
      inpaint.inpaintSync(rgba, width, height, [], {
        holeMask: mask,
        relaxIterations: relaxIterations
      });
      return { data: rgba, width: width, height: height };
    }
  };
}

module.exports = {
  VIDEO_POC_LIMITS: VIDEO_POC_LIMITS,
  fitOutputSize: fitOutputSize,
  validateVideoInspection: validateVideoInspection,
  createFrameProcessor: createFrameProcessor
};
