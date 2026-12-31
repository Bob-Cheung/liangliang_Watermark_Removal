/**
 * Thin WeChat canvas adapter. All pixels are read and written locally through
 * an offscreen 2D canvas; there is no network code in this module.
 */

var policyModule = require("../core/policy");

function codedError(code, detail) {
  var error = new Error(detail || code);
  error.code = code;
  return error;
}

function getFs() {
  return wx.getFileSystemManager();
}

function createCanvas(width, height) {
  if (typeof wx.createOffscreenCanvas !== "function") {
    throw codedError("DEVICE_UNSUPPORTED", "createOffscreenCanvas unavailable");
  }
  try {
    return wx.createOffscreenCanvas({ type: "2d", width: width, height: height });
  } catch (error) {
    throw codedError("DEVICE_UNSUPPORTED", error && error.message);
  }
}

function loadCanvasImage(canvas, src) {
  return new Promise(function (resolve, reject) {
    var image;
    try {
      image = canvas.createImage();
    } catch (error) {
      reject(codedError("MEMORY_FAILED", error && error.message));
      return;
    }
    var settled = false;
    image.onload = function () {
      if (settled) return;
      settled = true;
      resolve(image);
    };
    image.onerror = function () {
      if (settled) return;
      settled = true;
      reject(codedError("DETECTION_FAILED", "image decode failed"));
    };
    image.src = src;
  });
}

function inspectImage(src) {
  return new Promise(function (resolve, reject) {
    wx.getImageInfo({
      src: src,
      success: function (info) {
        var format = policyModule.normalizeFormat(info.type);
        if (!format) {
          var matched = /\.(jpe?g|png|webp)(?:$|\?)/i.exec(info.path || src || "");
          if (matched) format = policyModule.normalizeFormat(matched[1]);
          else format = policyModule.normalizeFormat((src || "").split(".").pop());
        }
        resolve({
          width: info.width,
          height: info.height,
          format: format,
          path: info.path || src
        });
      },
      fail: function (error) {
        reject(codedError("UNSUPPORTED_FORMAT", error && error.errMsg));
      }
    });
  });
}

function getFileSize(path) {
  try {
    var stat = getFs().statSync(path);
    return stat && typeof stat.size === "number" ? stat.size : 0;
  } catch (error) {
    return 0;
  }
}

function readPixels(src, width, height) {
  var canvas;
  try {
    canvas = createCanvas(width, height);
  } catch (error) {
    return Promise.reject(error);
  }
  return loadCanvasImage(canvas, src).then(function (image) {
    var ctx = canvas.getContext("2d");
    if (!ctx) throw codedError("DEVICE_UNSUPPORTED", "2d context unavailable");
    try {
      ctx.imageSmoothingEnabled = true;
      if ("imageSmoothingQuality" in ctx) ctx.imageSmoothingQuality = "high";
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(image, 0, 0, width, height);
      var imageData = ctx.getImageData(0, 0, width, height);
      return { canvas: canvas, ctx: ctx, imageData: imageData, image: image };
    } catch (error) {
      throw codedError("MEMORY_FAILED", error && error.message);
    }
  });
}

/**
 * Read a bounded analysis copy. The long edge is capped by the detector policy
 * so detection memory stays bounded for large source images.
 */
function readAnalysisPixels(src, sourceWidth, sourceHeight) {
  var maxEdge = policyModule.POLICY.detector.analysisEdge;
  var scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
  var width = Math.max(1, Math.round(sourceWidth * scale));
  var height = Math.max(1, Math.round(sourceHeight * scale));
  return readPixels(src, width, height).then(function (result) {
    result.width = width;
    result.height = height;
    return result;
  });
}

function readFullPixels(src, width, height) {
  return readPixels(src, width, height).then(function (result) {
    result.width = width;
    result.height = height;
    return result;
  });
}

function exportCanvasToPng(canvas, width, height, destPath) {
  return new Promise(function (resolve, reject) {
    try {
      wx.canvasToTempFilePath({
        canvas: canvas,
        x: 0,
        y: 0,
        width: width,
        height: height,
        destWidth: width,
        destHeight: height,
        fileType: "png",
        quality: 1,
        success: function (result) {
          try {
            getFs().copyFileSync(result.tempFilePath, destPath);
            resolve(destPath);
          } catch (error) {
            reject(codedError("EXPORT_FAILED", error && error.message));
          }
        },
        fail: function (error) {
          reject(codedError("EXPORT_FAILED", error && error.errMsg));
        }
      });
    } catch (error) {
      reject(codedError("EXPORT_FAILED", error && error.message));
    }
  });
}

function putPixels(canvas, imageData) {
  var ctx = canvas.getContext("2d");
  ctx.putImageData(imageData, 0, 0);
}

function releaseCanvas(result) {
  if (!result) return;
  try {
    result.image = null;
    result.imageData = null;
    result.ctx = null;
    if (result.canvas) {
      result.canvas.width = 1;
      result.canvas.height = 1;
    }
  } catch (error) {
    // Releasing a temporary canvas is best-effort; it is never user data.
  }
}

module.exports = {
  codedError: codedError,
  createCanvas: createCanvas,
  inspectImage: inspectImage,
  getFileSize: getFileSize,
  readAnalysisPixels: readAnalysisPixels,
  readFullPixels: readFullPixels,
  exportCanvasToPng: exportCanvasToPng,
  putPixels: putPixels,
  releaseCanvas: releaseCanvas
};
