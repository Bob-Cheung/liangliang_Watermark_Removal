/**
 * End-side short-video repair adapter for real WeChat devices.
 *
 * Pipeline (all local, no upload):
 *   wx.createVideoDecoder -> per-frame RGBA
 *   -> existing local diffusion repair (mask is fixed for the whole clip)
 *   -> offscreen WebGL1 canvas -> wx.createMediaRecorder (video-only MP4)
 *   -> wx.createMediaContainer (same-container video + original audio track)
 *
 * IMPORTANT: the WeChat DevTools simulator rejects MediaRecorder.start().
 * This module is therefore only reachable on a compatible real device; its
 * platform adapter still needs real-device validation before we can call video
 * verified/released. Pure helpers are unit-tested in tests/video-plan.test.js.
 */

var policyModule = require("../core/policy");
var errors = require("../core/errors");
var frameCore = require("../experimental/video/frame-pipeline");
var graphics = require("./image-processor");

var fs = null;
function fileSystem() {
  if (!fs) fs = wx.getFileSystemManager();
  return fs;
}

function codedError(code, detail) {
  var error = new Error(detail || code);
  error.code = code;
  return error;
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function getFileSize(path) {
  try {
    var stat = fileSystem().statSync(path);
    return stat && typeof stat.size === "number" ? stat.size : 0;
  } catch (error) {
    return 0;
  }
}

function copyFile(src, dest) {
  try {
    fileSystem().copyFileSync(src, dest);
  } catch (error) {
    throw codedError("VIDEO_ENCODE_FAILED", error && error.message);
  }
}

function removeFile(path) {
  try { if (path) fileSystem().unlinkSync(path); } catch (error) {}
}

function asUint8(data) {
  if (!data) return null;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

function withTimeout(promise, timeoutMs, code, message) {
  return new Promise(function (resolve, reject) {
    var settled = false;
    var timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      reject(codedError(code, message || "operation timeout"));
    }, timeoutMs);
    Promise.resolve(promise).then(function (value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }, function (error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
  });
}

/**
 * Accept callback-style and Promise-style WeChat APIs. Resolves exactly once.
 */
function callAsync(target, method, options, timeoutMs, code) {
  return new Promise(function (resolve, reject) {
    var settled = false;
    var timer = null;
    function finish(error, value) {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) {
        var wrapped = error && error.code ? error : codedError(code || "VIDEO_DECODE_FAILED", error && (error.errMsg || error.message || String(error)));
        reject(wrapped);
      } else {
        resolve(value);
      }
    }
    if (timeoutMs) {
      timer = setTimeout(function () { finish(codedError(code || "VIDEO_DECODE_FAILED", method + " timeout")); }, timeoutMs);
    }
    try {
      var request = Object.assign({}, options || {}, {
        success: function (value) { finish(null, value); },
        fail: function (error) { finish(error || new Error(method + " failed")); }
      });
      var returned = target[method](request);
      if (returned && typeof returned.then === "function") {
        returned.then(function (value) { finish(null, value); }, function (error) { finish(error || new Error(method + " rejected")); });
      } else if (returned !== undefined && !options) {
        finish(null, returned);
      }
    } catch (error) {
      finish(error);
    }
  });
}

function deviceEnvironment() {
  var device = {};
  var base = {};
  try { device = typeof wx.getDeviceInfo === "function" ? wx.getDeviceInfo() : {}; } catch (error) {}
  try { base = typeof wx.getAppBaseInfo === "function" ? wx.getAppBaseInfo() : {}; } catch (error) {}
  return { device: device || {}, base: base || {} };
}

/**
 * The DevTools APIs exist but MediaRecorder.start() is a debug stub, so the
 * simulator is gated explicitly instead of letting the user select a video
 * that can never be encoded there.
 */
function getVideoCapability() {
  if (!policyModule.POLICY.video.enabled) return { supported: false, reason: "DISABLED", message: errors.messageFor("VIDEO_DEVICE_UNSUPPORTED") };
  var env = deviceEnvironment();
  if (env.device.platform === "devtools") {
    return { supported: false, reason: "DEVTOOLS", message: errors.messageFor("VIDEO_DEVTOOLS_UNSUPPORTED") };
  }
  var required = ["createVideoDecoder", "createMediaRecorder", "createMediaContainer", "createOffscreenCanvas"];
  for (var i = 0; i < required.length; i++) {
    if (typeof wx[required[i]] !== "function") {
      return { supported: false, reason: "MISSING_API", message: errors.messageFor("VIDEO_DEVICE_UNSUPPORTED") };
    }
  }
  if (!env.base.SDKVersion || !policyModule.supportsVideo(env.base.SDKVersion)) {
    return { supported: false, reason: "SDK_TOO_OLD", message: errors.messageFor("VIDEO_DEVICE_UNSUPPORTED") };
  }
  return { supported: true, reason: "", message: "" };
}

function formatFromPath(path) {
  var match = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(String(path || ""));
  return match ? policyModule.normalizeFormat(match[1]) : "";
}

async function inspectVideo(srcPath, hint) {
  var h = hint || {};
  var info = null;
  try {
    info = await callAsync(wx, "getVideoInfo", { src: srcPath }, 5000, "VIDEO_DECODE_FAILED");
  } catch (error) {
    info = null;
  }
  var raw = info || {};
  var width = Number(raw.width || h.width);
  var height = Number(raw.height || h.height);
  var rawDuration = Number(raw.duration);
  var hintDuration = h.durationSec != null ? h.durationSec : h.duration;
  var duration = Number(rawDuration > 0 ? rawDuration : hintDuration);
  var fps = Number(raw.fps);
  if (!Number.isFinite(fps) || fps <= 0 || fps > 240) fps = 25;
  var sizeBytes = Number(h.sizeBytes) || getFileSize(srcPath) || Number(raw.size);
  var declaredFormat = policyModule.normalizeFormat(raw.type || raw.format || "");
  var format = policyModule.POLICY.video.formats.indexOf(declaredFormat) !== -1
    ? declaredFormat
    : formatFromPath(raw.path || srcPath);
  return {
    path: raw.path || srcPath,
    width: width,
    height: height,
    durationSec: duration,
    sizeBytes: sizeBytes,
    fps: fps,
    format: format
  };
}

function inferPtsDiv(delta, fps) {
  var d = Math.abs(Number(delta) || 0);
  if (!d || !Number.isFinite(d)) return 0;
  var expected = 1 / (fps || 25);
  if (d >= expected * 1e5) return 1000000;
  if (d >= expected * 1e2) return 1000;
  if (d < expected * 50) return 1;
  return 0;
}

/**
 * Synchronous getFrameData() may return null while the decoder buffer is
 * filling. Wait briefly for the next frame; null after the deadline means end.
 */
async function nextFrame(decoder, timeoutMs, isEnded) {
  var deadline = Date.now() + (timeoutMs || 4000);
  var tries = 0;
  for (;;) {
    var frame = null;
    try { frame = decoder.getFrameData(); }
    catch (error) { throw codedError("VIDEO_DECODE_FAILED", error && error.message); }
    if (frame && frame.data) return frame;
    if (typeof isEnded === "function" && isEnded()) return null;
    if (Date.now() > deadline) return null;
    tries++;
    await sleep(tries < 3 ? 0 : 8);
  }
}

function stopDecoder(decoder) {
  if (!decoder) return;
  try { if (typeof decoder.stop === "function") decoder.stop(); } catch (error) {}
  try { if (typeof decoder.remove === "function") decoder.remove(); } catch (error) {}
}

function copyRgbaFrame(frame) {
  var view = asUint8(frame.data);
  if (!view || !frame.width || !frame.height || view.length !== frame.width * frame.height * 4) {
    throw codedError("VIDEO_DECODE_FAILED", "decoder frame is not RGBA");
  }
  return { data: view.slice(), width: frame.width, height: frame.height };
}

/**
 * Decode representative frames for detection. We take the first frame, a
 * middle frame and a near-end frame in a single sequential decode pass.
 * Returned buffers are copies and can be released by dropping the array.
 */
async function decodeSamples(sourcePath, options) {
  var o = options || {};
  var duration = Math.max(0, Number(o.durationSec) || 0);
  var fps = Math.max(1, Number(o.fps) || 25);
  var targets = Array.isArray(o.targets) && o.targets.length
    ? o.targets.map(Number).filter(function (value) { return Number.isFinite(value) && value >= 0; })
    : [0, duration / 2, Math.max(0, duration - 0.25)];
  targets.sort(function (a, b) { return a - b; });
  var wanted = [];
  for (var t = 0; t < targets.length; t++) {
    if (!wanted.length || targets[t] - wanted[wanted.length - 1] > 0.1) wanted.push(targets[t]);
  }
  if (typeof wx.createVideoDecoder !== "function") throw codedError("VIDEO_DEVICE_UNSUPPORTED");
  var decoder = null;
  var ended = false;
  var samples = [];
  try {
    decoder = wx.createVideoDecoder();
    try { if (typeof decoder.on === "function") decoder.on("ended", function () { ended = true; }); } catch (error) {}
    await callAsync(decoder, "start", { source: sourcePath, mode: 1 }, 8000, "VIDEO_DECODE_FAILED");
    var nextTarget = 0;
    var frameIndex = 0;
    var basePts = null;
    var lastPts = null;
    var ptsDiv = 0;
    var maxFrames = Math.ceil(duration * fps * 1.4) + 40;
    while (nextTarget < wanted.length && frameIndex < maxFrames) {
      if (typeof o.shouldCancel === "function" && o.shouldCancel()) throw codedError("CANCELLED");
      var frame = await nextFrame(decoder, 5000, function () { return ended; });
      if (!frame) break;
      var rawPts = Number(frame.pkPts != null ? frame.pkPts : frame.pts);
      if (!Number.isFinite(rawPts)) rawPts = 0;
      if (lastPts != null && !ptsDiv) ptsDiv = inferPtsDiv(rawPts - lastPts, fps);
      if (basePts == null) basePts = rawPts;
      lastPts = rawPts;
      var seconds = ptsDiv ? (rawPts - basePts) / ptsDiv : frameIndex / fps;
      if (!Number.isFinite(seconds) || seconds < 0) seconds = frameIndex / fps;
      frameIndex++;
      while (nextTarget < wanted.length && seconds + 0.04 >= wanted[nextTarget] && samples.length < targets.length) {
        var copy = copyRgbaFrame(frame);
        copy.timeSec = Math.min(duration || seconds, Math.max(0, seconds));
        samples.push(copy);
        nextTarget++;
      }
    }
    if (typeof o.shouldCancel === "function" && o.shouldCancel()) throw codedError("CANCELLED");
    if (!samples.length) throw codedError("VIDEO_DECODE_FAILED", "no decodable frames");
    return samples;
  } catch (error) {
    if (error && (error.code === "CANCELLED" || error.code === "VIDEO_DECODE_FAILED" || error.code === "VIDEO_DEVICE_UNSUPPORTED")) throw error;
    throw codedError("VIDEO_DECODE_FAILED", error && error.message);
  } finally {
    stopDecoder(decoder);
  }
}

/** Write one decoded RGBA sample into a full-resolution PNG poster. */
async function writeFramePng(sample, destPath) {
  var canvas = null;
  try {
    canvas = graphics.createCanvas(sample.width, sample.height);
    var ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2d context unavailable");
    var imageData = ctx.createImageData(sample.width, sample.height);
    imageData.data.set(sample.data);
    ctx.putImageData(imageData, 0, 0);
    await graphics.exportCanvasToPng(canvas, sample.width, sample.height, destPath);
    return destPath;
  } catch (error) {
    throw codedError("VIDEO_DECODE_FAILED", error && error.message);
  } finally {
    if (canvas) {
      try { canvas.width = 1; canvas.height = 1; } catch (error) {}
    }
  }
}

var VERT_SOURCE = [
  "attribute vec2 a_pos;",
  "varying vec2 v_uv;",
  "void main() {",
  "  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);",
  "  gl_Position = vec4(a_pos, 0.0, 1.0);",
  "}"
].join("\n");

var FRAG_SOURCE = [
  "precision mediump float;",
  "varying vec2 v_uv;",
  "uniform sampler2D u_tex;",
  "void main() { gl_FragColor = vec4(texture2D(u_tex, v_uv).rgb, 1.0); }"
].join("\n");

/**
 * WebGL1 is required because wx.createMediaRecorder only accepts a WebGL
 * canvas. The repaired RGBA frame is uploaded as a texture and drawn
 * full-screen; all repair logic stays on the CPU in core/inpaint.
 */
function createRenderer(canvas, width, height) {
  var gl = canvas.getContext("webgl", { preserveDrawingBuffer: true });
  if (!gl) throw codedError("VIDEO_ENCODE_FAILED", "webgl context unavailable");
  function compile(type, source) {
    var shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      var detail = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw codedError("VIDEO_ENCODE_FAILED", "shader compile: " + detail);
    }
    return shader;
  }
  var vs = compile(gl.VERTEX_SHADER, VERT_SOURCE);
  var fs = compile(gl.FRAGMENT_SHADER, FRAG_SOURCE);
  var program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    var linkDetail = gl.getProgramInfoLog(program);
    throw codedError("VIDEO_ENCODE_FAILED", "shader link: " + linkDetail);
  }
  gl.useProgram(program);
  var buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  var pos = gl.getAttribLocation(program, "a_pos");
  gl.enableVertexAttribArray(pos);
  gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
  var texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.uniform1i(gl.getUniformLocation(program, "u_tex"), 0);
  gl.viewport(0, 0, width, height);
  gl.clearColor(0, 0, 0, 1);
  var texW = 0;
  var texH = 0;
  return {
    draw: function (frame) {
      var bytes = asUint8(frame.data);
      if (!bytes) throw codedError("VIDEO_ENCODE_FAILED", "frame view invalid");
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      if (frame.width !== texW || frame.height !== texH) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, frame.width, frame.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        texW = frame.width;
        texH = frame.height;
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, frame.width, frame.height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      }
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    destroy: function () {
      try {
        gl.deleteTexture(texture); gl.deleteBuffer(buffer); gl.deleteProgram(program);
        gl.deleteShader(vs); gl.deleteShader(fs);
      } catch (error) {}
    }
  };
}

function startRecorder(recorder) {
  return new Promise(function (resolve, reject) {
    var settled = false;
    var timer = null;
    function ok() { if (!settled) { settled = true; if (timer) clearTimeout(timer); resolve(); } }
    function bad(error) { if (!settled) { settled = true; if (timer) clearTimeout(timer); reject(codedError("VIDEO_ENCODE_FAILED", error && (error.errMsg || error.message))); } }
    try {
      if (typeof recorder.on === "function") {
        recorder.on("start", ok);
        recorder.on("error", bad);
      }
    } catch (error) {}
    try {
      var result = recorder.start();
      if (result && typeof result.then === "function") result.then(ok, bad);
      else setTimeout(ok, 300);
    } catch (error) { bad(error); }
    timer = setTimeout(function () { bad(new Error("recorder start timeout")); }, 5000);
  });
}

function stopRecorder(recorder) {
  return new Promise(function (resolve, reject) {
    var settled = false;
    var timer = null;
    function ok(value) {
      if (settled) return;
      var path = value && (value.tempFilePath || (value.tempFilePaths && value.tempFilePaths[0]));
      // Some base libraries resolve stop() without a path and deliver the
      // file later through the 'stop' event; wait for the timeout instead.
      if (!path) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(path);
    }
    function bad(error) { if (!settled) { settled = true; if (timer) clearTimeout(timer); reject(codedError("VIDEO_ENCODE_FAILED", error && (error.errMsg || error.message || error))); } }
    try { if (typeof recorder.on === "function") recorder.on("stop", ok); } catch (error) {}
    try {
      var result = recorder.stop();
      if (result && typeof result.then === "function") result.then(ok, bad);
    } catch (error) { bad(error); }
    timer = setTimeout(function () { bad(new Error("recorder stop timeout")); }, 30000);
  });
}

function requestRecordedFrame(recorder) {
  return new Promise(function (resolve, reject) {
    var settled = false;
    var timer = setTimeout(function () { finish(new Error("requestFrame timeout")); }, 4000);
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(codedError("VIDEO_ENCODE_FAILED", error.message || "requestFrame failed"));
      else resolve();
    }
    try {
      var result = recorder.requestFrame(function () { finish(null); });
      if (result && typeof result.then === "function") result.then(function () { finish(null); }, function (error) { finish(error || new Error("requestFrame rejected")); });
    } catch (error) { finish(error); }
  });
}

function trackKind(track) {
  var raw = track && (track.kind || track.type || track.trackType || track.mediaType) || "";
  var key = String(raw).toLowerCase();
  if (key.indexOf("audio") > -1) return "audio";
  if (key.indexOf("video") > -1) return "video";
  if (track && (track.sampleRate || track.channelCount || track.channels)) return "audio";
  return "";
}

async function addTrack(container, track) {
  try {
    var returned = container.addTrack(track);
    if (returned && typeof returned.then === "function") await returned;
  } catch (error) {
    var message = error && (error.errMsg || error.message) || String(error);
    if (String(message).indexOf("601") === -1) throw codedError("VIDEO_AUDIO_MERGE_FAILED", message);
  }
}

/**
 * Put the processed video track and the ORIGINAL audio track into the same
 * MediaContainer. A silent original remains silent. If an original has audio
 * but the export cannot be completed we fail: we never quietly drop sound.
 */
async function mergeOriginalAudio(silentVideoPath, sourcePath, destPath) {
  var container = null;
  try {
    container = wx.createMediaContainer();
    var original = await callAsync(container, "extractDataSource", { source: sourcePath }, 20000, "VIDEO_AUDIO_MERGE_FAILED");
    var originalTracks = original && original.tracks || [];
    var audioTrack = null;
    for (var i = 0; i < originalTracks.length; i++) if (trackKind(originalTracks[i]) === "audio") { audioTrack = originalTracks[i]; break; }
    if (!audioTrack) {
      copyFile(silentVideoPath, destPath);
      return { hasAudio: false };
    }
    var encoded = await callAsync(container, "extractDataSource", { source: silentVideoPath }, 20000, "VIDEO_AUDIO_MERGE_FAILED");
    var encodedTracks = encoded && encoded.tracks || [];
    var videoTrack = null;
    for (var j = 0; j < encodedTracks.length; j++) if (trackKind(encodedTracks[j]) === "video") { videoTrack = encodedTracks[j]; break; }
    if (!videoTrack) throw codedError("VIDEO_AUDIO_MERGE_FAILED", "processed video track missing");
    await addTrack(container, videoTrack);
    await addTrack(container, audioTrack);
    var exported = await callAsync(container, "export", {}, 120000, "VIDEO_AUDIO_MERGE_FAILED");
    var mergedPath = exported && (exported.tempFilePath || (exported.tempFilePaths && exported.tempFilePaths[0]));
    if (!mergedPath) throw codedError("VIDEO_AUDIO_MERGE_FAILED", "export returned no path");
    copyFile(mergedPath, destPath);
    removeFile(mergedPath);
    return { hasAudio: true };
  } catch (error) {
    if (error && error.code) throw error;
    throw codedError("VIDEO_AUDIO_MERGE_FAILED", error && error.message);
  } finally {
    if (container) { try { container.destroy(); } catch (error) {} }
  }
}

/**
 * Decode every frame, repair it with the confirmed timed mask for that frame
 * (or pass it through untouched during a clean gap), record through a WebGL
 * canvas, merge original audio and validate the final MP4.
 *
 * @returns {Promise<{path:string,width:number,height:number,durationSec:number,hasAudio:boolean,bytes:number}>}
 */
async function processVideo(options) {
  var o = options || {};
  if (!o.sourcePath || !o.outPath) throw codedError("VIDEO_ENCODE_FAILED", "missing paths");
  var width = Number(o.width);
  var height = Number(o.height);
  var durationSec = Number(o.durationSec);
  var fps = Math.min(policyModule.POLICY.video.maxFps, Math.max(1, Number(o.fps) || 25));
  var report = function (percent, title, detail) {
    try { if (typeof o.onProgress === "function") o.onProgress(Math.max(0, Math.min(100, percent)), title || "", detail || ""); } catch (error) {}
  };
  var shouldCancel = function () { return typeof o.shouldCancel === "function" && o.shouldCancel(); };
  var capability = getVideoCapability();
  if (capability.supported === false) {
    var cap = capability;
    throw codedError(cap.reason === "DEVTOOLS" ? "VIDEO_DEVTOOLS_UNSUPPORTED" : "VIDEO_DEVICE_UNSUPPORTED", cap.reason);
  }
  var timeline = Array.isArray(o.maskTimeline) ? o.maskTimeline.slice().sort(function (a, b) { return a.startSec - b.startSec; }) : null;
  if ((!timeline || !timeline.length) && !o.holeMask) throw codedError("VIDEO_ENCODE_FAILED", "missing mask timeline");
  var fallbackMask = o.holeMask || null;
  function maskAt(timeSec) {
    if (!timeline) return fallbackMask;
    for (var i = 0; i < timeline.length; i++) {
      var segment = timeline[i];
      if (timeSec >= Number(segment.startSec) && timeSec < Number(segment.endSec)) return segment.mask;
    }
    return null;
  }
  var activeMask = null;
  var activeProcessor = null;
  var renderer = null;
  var recorder = null;
  var decoder = null;
  var ended = false;
  var canvas = null;
  var recordedTemp = "";
  var silentTemp = "";
  try {
    report(2, "准备视频编码", "仅在本机逐帧处理，请保持小程序在前台。");
    canvas = wx.createOffscreenCanvas({ type: "webgl", width: width, height: height });
    if (!canvas || !canvas.getContext) throw codedError("VIDEO_ENCODE_FAILED", "webgl canvas unavailable");
    renderer = createRenderer(canvas, width, height);
    recorder = wx.createMediaRecorder(canvas, {
      fps: fps,
      duration: Math.max(5, Math.ceil(durationSec)),
      videoBitsPerSecond: policyModule.POLICY.video.bitsPerSecond,
      width: width,
      height: height
    });
    if (!recorder) throw codedError("VIDEO_ENCODE_FAILED", "recorder unavailable");
    await startRecorder(recorder);
    decoder = wx.createVideoDecoder();
    try { if (typeof decoder.on === "function") decoder.on("ended", function () { ended = true; }); } catch (error) {}
    await callAsync(decoder, "start", { source: o.sourcePath, mode: 1 }, 8000, "VIDEO_DECODE_FAILED");
    var expected = Math.max(1, Math.round(durationSec * fps));
    var maxFrames = Math.ceil(expected * 1.35) + 30;
    var done = 0;
    var lastReport = 0;
    var basePts = null;
    var lastPts = null;
    var ptsDiv = 0;
    while (true) {
      if (shouldCancel()) throw codedError("CANCELLED");
      var frame = await nextFrame(decoder, 5000, function () { return ended; });
      if (!frame) break;
      if (frame.width !== width || frame.height !== height) throw codedError("VIDEO_ENCODE_FAILED", "frame size mismatch");
      if (done >= maxFrames) throw codedError("VIDEO_ENCODE_FAILED", "too many frames");
      var rawPts = Number(frame.pkPts != null ? frame.pkPts : frame.pts);
      if (!Number.isFinite(rawPts)) rawPts = 0;
      if (lastPts !== null && !ptsDiv) ptsDiv = inferPtsDiv(rawPts - lastPts, fps);
      if (basePts === null) basePts = rawPts;
      lastPts = rawPts;
      var frameTime = ptsDiv ? (rawPts - basePts) / ptsDiv : done / fps;
      if (!Number.isFinite(frameTime) || frameTime < 0) frameTime = done / fps;
      frameTime = Math.max(0, Math.min(Math.max(0, durationSec - 0.0001), frameTime));
      var holeMask = maskAt(frameTime);
      var repaired;
      if (holeMask) {
        if (holeMask !== activeMask || !activeProcessor) {
          activeProcessor = frameCore.createFrameProcessor({
            width: width, height: height, holeMask: holeMask, relaxIterations: o.relaxIterations
          });
          activeMask = holeMask;
        }
        repaired = activeProcessor.processFrame({ data: frame.data, width: frame.width, height: frame.height });
      } else {
        var originalView = asUint8(frame.data);
        if (!originalView || originalView.length !== width * height * 4) throw codedError("VIDEO_ENCODE_FAILED", "frame view invalid");
        repaired = { data: originalView, width: width, height: height };
      }
      if (shouldCancel()) throw codedError("CANCELLED");
      // Official MediaRecorder example awaits requestFrame, then renders.
      await requestRecordedFrame(recorder);
      renderer.draw(repaired);
      done++;
      var now = Date.now();
      if (now - lastReport > 180 || done === expected) {
        lastReport = now;
        var shownSec = Math.min(durationSec, frameTime + 1 / fps);
        report(6 + 78 * Math.min(1, Math.max(done / expected, shownSec / durationSec)), "逐帧修复并录制", "已处理约 " + Math.round(shownSec * 10) / 10 + " / " + Math.round(durationSec * 10) / 10 + " 秒画面");
      }
    }
    if (!done) throw codedError("VIDEO_DECODE_FAILED", "no decodable frames");
    if (shouldCancel()) throw codedError("CANCELLED");
    report(86, "整理画面轨", "正在结束逐帧录制。");
    stopDecoder(decoder); decoder = null;
    recordedTemp = await stopRecorder(recorder);
    try { recorder.destroy(); } catch (error) {}
    recorder = null;
    if (renderer) { renderer.destroy(); renderer = null; }
    try { if (canvas) { canvas.width = 1; canvas.height = 1; } } catch (error) {}
    canvas = null;
    if (shouldCancel()) throw codedError("CANCELLED");
    report(90, "合并原声", "正在把原视频音轨放回成片；原视频无声时保持无声。");
    silentTemp = workspaceTempPath(o.outPath, "video-only.mp4");
    copyFile(recordedTemp, silentTemp);
    removeFile(recordedTemp); recordedTemp = "";
    var merged = await mergeOriginalAudio(silentTemp, o.sourcePath, o.outPath);
    removeFile(silentTemp); silentTemp = "";
    report(96, "校验成片", "正在确认输出视频可读取、分辨率一致。");
    var checked = await inspectVideo(o.outPath, { sizeBytes: getFileSize(o.outPath) });
    if (checked.width !== width || checked.height !== height || !(checked.durationSec > 0)) {
      throw codedError("VIDEO_ENCODE_FAILED", "exported video validation failed");
    }
    if (shouldCancel()) throw codedError("CANCELLED");
    report(100, "完成", "成片已生成。");
    return {
      path: o.outPath, width: checked.width, height: checked.height,
      durationSec: checked.durationSec, hasAudio: merged.hasAudio, bytes: getFileSize(o.outPath)
    };
  } catch (error) {
    if (error && error.code === "CANCELLED") {
      // Caller turns cancellation into clean-up; let it pass through.
    }
    if (!error || !error.code) throw codedError("VIDEO_ENCODE_FAILED", error && error.message);
    throw error;
  } finally {
    stopDecoder(decoder);
    if (recorder) { try { recorder.destroy(); } catch (error) {} }
    if (renderer) { try { renderer.destroy(); } catch (error) {} }
    if (canvas) { try { canvas.width = 1; canvas.height = 1; } catch (error) {} }
    removeFile(recordedTemp);
    removeFile(silentTemp);
  }
}

function workspaceTempPath(finalPath, name) {
  var slash = Math.max(String(finalPath).lastIndexOf("/"), String(finalPath).lastIndexOf("\\"));
  return (slash >= 0 ? String(finalPath).slice(0, slash + 1) : "") + name;
}

module.exports = {
  getVideoCapability: getVideoCapability,
  inspectVideo: inspectVideo,
  decodeSamples: decodeSamples,
  writeFramePng: writeFramePng,
  processVideo: processVideo,
  inferPtsDiv: inferPtsDiv,
  trackKind: trackKind
};
