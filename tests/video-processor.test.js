const test = require("node:test");
const assert = require("node:assert/strict");
const video = require("../miniprogram/services/video-processor");

function withWx(stub, fn) {
  const old = global.wx;
  const restore = () => {
    if (old === undefined) delete global.wx;
    else global.wx = old;
  };
  global.wx = stub;
  let result;
  try { result = fn(); } catch (error) { restore(); throw error; }
  if (result && typeof result.then === "function") return result.finally(restore);
  restore();
  return result;
}

test("video capability is explicitly gated in DevTools and for missing APIs", () => {
  const api = {
    createVideoDecoder() {}, createMediaRecorder() {}, createMediaContainer() {}, createOffscreenCanvas() {}
  };
  withWx(Object.assign({ getDeviceInfo: () => ({ platform: "devtools" }), getAppBaseInfo: () => ({ SDKVersion: "3.18.3" }) }, api), () => {
    const cap = video.getVideoCapability();
    assert.equal(cap.supported, false);
    assert.equal(cap.reason, "DEVTOOLS");
    assert.match(cap.message, /真机/);
  });
  withWx(Object.assign({ getDeviceInfo: () => ({ platform: "ios" }), getAppBaseInfo: () => ({ SDKVersion: "3.18.3" }) }, api), () => {
    assert.equal(video.getVideoCapability().supported, true);
  });
  withWx({ getDeviceInfo: () => ({ platform: "ios" }), getAppBaseInfo: () => ({ SDKVersion: "3.18.3" }) }, () => {
    assert.equal(video.getVideoCapability().reason, "MISSING_API");
  });
  withWx(Object.assign({ getDeviceInfo: () => ({ platform: "ios" }), getAppBaseInfo: () => ({ SDKVersion: "2.16.0" }) }, api), () => {
    assert.equal(video.getVideoCapability().reason, "SDK_TOO_OLD");
  });
});

test("processVideo refuses to start in the simulator before touching any encoder", async () => {
  await withWx({ getDeviceInfo: () => ({ platform: "devtools" }), getAppBaseInfo: () => ({ SDKVersion: "3.18.3" }) }, async () => {
    await assert.rejects(
      () => video.processVideo({ sourcePath: "/tmp/in.mp4", outPath: "/tmp/out.mp4", width: 2, height: 2, durationSec: 1, fps: 25, holeMask: new Uint8Array(4) }),
      (error) => error.code === "VIDEO_DEVTOOLS_UNSUPPORTED"
    );
  });
});

test("inspectVideo falls back to the path format and hint duration when metadata is incomplete", async () => {
  await withWx({ getVideoInfo: (options) => options.success({ width: 1280, height: 720, duration: 0, type: "unknown" }) }, async () => {
    const info = await video.inspectVideo("/tmp/movie.mp4", { sizeBytes: 123, width: 1280, height: 720, durationSec: 7.5 });
    assert.equal(info.format, "mp4");
    assert.equal(info.durationSec, 7.5);
    assert.equal(info.fps, 25);
    assert.equal(info.sizeBytes, 123);
  });
});

test("decodeSamples reads first/middle/near-end frames and stops the decoder", async () => {
  const width = 4, height = 4;
  let index = 0, stopped = false;
  const endedCallbacks = [];
  const decoder = {
    start: () => Promise.resolve(),
    on(event, cb) { if (event === "ended") endedCallbacks.push(cb); },
    getFrameData() {
      if (index >= 25) { endedCallbacks.forEach((cb) => cb()); return null; }
      const i = index++;
      const data = new Uint8ClampedArray(width * height * 4);
      for (let p = 0; p < data.length; p += 4) { data[p] = 10 + i; data[p + 3] = 255; }
      return { data: data.buffer, width, height, pkPts: i * 40000 };
    },
    stop() { stopped = true; }, remove() {}
  };
  await withWx({ createVideoDecoder: () => decoder }, async () => {
    const samples = await video.decodeSamples("/tmp/in.mp4", { durationSec: 1, fps: 25 });
    assert.equal(samples.length, 3);
    assert.ok(samples[0].timeSec < 0.05);
    assert.ok(Math.abs(samples[1].timeSec - 0.5) < 0.08);
    assert.ok(Math.abs(samples[2].timeSec - 0.75) < 0.08);
    assert.equal(samples[0].data[0], 10);
    assert.equal(samples[2].data[0], 28);
    assert.equal(stopped, true);
  });
});

test("PTS units and audio/video tracks are normalized for heterogeneous devices", () => {
  assert.equal(video.inferPtsDiv(40000, 25), 1000000);
  assert.equal(video.inferPtsDiv(40, 25), 1000);
  assert.equal(video.inferPtsDiv(0.04, 25), 1);
  assert.equal(video.inferPtsDiv(0, 25), 0);
  assert.equal(video.trackKind({ kind: "audio" }), "audio");
  assert.equal(video.trackKind({ type: "video/track" }), "video");
  assert.equal(video.trackKind({ sampleRate: 48000 }), "audio");
  assert.equal(video.trackKind({}), "");
});

test("processVideo control flow repairs every frame, records, merges audio and validates output (fake platform adapter)", async () => {
  const width = 8;
  const height = 8;
  const mask = new Uint8Array(width * height);
  for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) mask[y * width + x] = 1;
  const originals = [];
  for (let f = 0; f < 3; f++) {
    const frame = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      frame[i] = 80 + x; frame[i + 1] = 90 + y; frame[i + 2] = 100 + f; frame[i + 3] = 255;
      if (x >= 3 && x < 5 && y >= 3 && y < 5) { frame[i] = 250; frame[i + 1] = 250; frame[i + 2] = 250; }
    }
    originals.push(frame);
  }
  const files = new Map([
    ["/tmp/in.mp4", { size: 5000 }], ["/tmp/recorded.mp4", { size: 777 }], ["/tmp/merged.mp4", { size: 888 }]
  ]);
  const fs = {
    statSync: (p) => { if (!files.has(p)) throw new Error("ENOENT " + p); return { size: files.get(p).size }; },
    copyFileSync: (a, b) => { if (!files.has(a)) throw new Error("ENOENT " + a); files.set(b, { size: files.get(a).size }); },
    unlinkSync: (p) => { files.delete(p); }
  };
  const state = { uploads: [], requested: 0, added: [], destroyedRecorder: false, destroyedContainer: false, decoderStopped: false, progress: [] };
  const gl = {
    createShader: () => ({}), shaderSource() {}, compileShader() {}, getShaderParameter: () => true, getShaderInfoLog: () => "",
    createProgram: () => ({}), attachShader() {}, linkProgram() {}, getProgramParameter: () => true, getProgramInfoLog: () => "",
    useProgram() {}, createBuffer: () => ({}), bindBuffer() {}, bufferData() {}, getAttribLocation: () => 0,
    enableVertexAttribArray() {}, vertexAttribPointer() {}, createTexture: () => ({}), bindTexture() {}, pixelStorei() {},
    texParameteri() {}, uniform1i() {}, getUniformLocation: () => ({}), viewport() {}, clearColor() {}, activeTexture() {},
    texImage2D(...args) { state.uploads.push(Uint8Array.from(args[args.length - 1])); },
    texSubImage2D(...args) { state.uploads.push(Uint8Array.from(args[args.length - 1])); },
    clear() {}, drawArrays() {}, deleteTexture() {}, deleteBuffer() {}, deleteProgram() {}, deleteShader() {}
  };
  const canvas = { width, height, getContext: (type) => type === "webgl" ? gl : null };
  const decoder = {
    index: 0, ended: [],
    start: () => Promise.resolve(), on(event, cb) { if (event === "ended") this.ended.push(cb); },
    getFrameData() {
      if (this.index < originals.length) {
        const frame = originals[this.index++];
        return { data: frame.buffer.slice(0), width, height };
      }
      this.ended.forEach((cb) => cb());
      return null;
    },
    stop() { state.decoderStopped = true; }, remove() {}
  };
  const recorder = {
    on() {}, start: () => Promise.resolve(), destroy() { state.destroyedRecorder = true; },
    requestFrame(cb) { state.requested++; if (cb) Promise.resolve().then(cb); return Promise.resolve(); },
    stop: () => Promise.resolve({ tempFilePath: "/tmp/recorded.mp4" })
  };
  const container = {
    extractDataSource(options) {
      return Promise.resolve({ tracks: options.source === "/tmp/in.mp4" ? [{ kind: "video" }, { kind: "audio", sampleRate: 48000 }] : [{ kind: "video" }] });
    },
    addTrack(track) { state.added.push(track.kind); return Promise.resolve(); },
    export: () => Promise.resolve({ tempFilePath: "/tmp/merged.mp4" }),
    destroy() { state.destroyedContainer = true; }
  };
  const stub = {
    getDeviceInfo: () => ({ platform: "ios" }), getAppBaseInfo: () => ({ SDKVersion: "3.18.3" }),
    getFileSystemManager: () => fs,
    getVideoInfo: (options) => options.success({ width, height, duration: 1, type: "mp4", fps: 25 }),
    createOffscreenCanvas: () => canvas,
    createVideoDecoder: () => decoder,
    createMediaRecorder: () => recorder,
    createMediaContainer: () => container
  };
  await withWx(stub, async () => {
    const result = await video.processVideo({
      sourcePath: "/tmp/in.mp4", outPath: "/tmp/out.mp4", width, height, durationSec: 1, fps: 25,
      holeMask: mask, relaxIterations: 12, onProgress: (p) => state.progress.push(p)
    });
    assert.equal(result.hasAudio, true);
    assert.equal(result.width, width);
    assert.equal(result.height, height);
    assert.equal(result.bytes, 888);
    assert.equal(state.requested, 3, "one requestFrame per decoded source frame");
    assert.equal(state.uploads.length, 3, "three processed frames drawn");
    assert.equal(state.decoderStopped, true);
    assert.equal(state.destroyedRecorder, true);
    assert.equal(state.destroyedContainer, true);
    assert.deepEqual(state.added.sort(), ["audio", "video"]);
    assert.equal(state.progress[state.progress.length - 1], 100);
    assert.ok(files.has("/tmp/out.mp4"));
    assert.equal(files.has("/tmp/merged.mp4"), false, "merged temp should be cleaned after copy");
    assert.equal(files.has("/tmp/video-only.mp4"), false, "silent intermediate should be cleaned");
    for (let f = 0; f < 3; f++) {
      const uploaded = state.uploads[f];
      const original = originals[f];
      for (let i = 0; i < width * height; i++) {
        if (mask[i]) continue;
        for (let k = 0; k < 4; k++) assert.equal(uploaded[i * 4 + k], original[i * 4 + k], "outside mask must be unchanged");
      }
      const within = (4 * width + 4) * 4;
      assert.notDeepEqual(Array.from(uploaded.slice(within, within + 3)), [250, 250, 250], "watermark block should be repaired before recording");
    }
  });
});
