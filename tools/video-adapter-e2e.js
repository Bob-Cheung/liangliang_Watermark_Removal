/*
 * Integration test for the video UI/service branch using mock platform
 * adapters (VideoDecoder / MediaRecorder / MediaContainer / album save).
 * The real app page logic, task persistence, detector, inpaint and WebGL
 * renderer run in the DevTools simulator. This is NOT real video encoding and
 * does NOT satisfy the real-device validation gate.
 *
 * Prerequisites: DevTools automation port 9427, current project compiled.
 */
const fs = require("fs");
const path = require("path");
const assert = require("node:assert/strict");
const automator = require("miniprogram-automator");
const ROOT = path.resolve(__dirname, "..");
const EVIDENCE = path.join(ROOT, "evidence");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const WIDTH = 320;
const HEIGHT = 212;
const FRAMES = 25;
const steps = [];
const exceptions = [];
function record(name, detail = "") {
  steps.push({ name, ok: true, detail });
  console.log("PASS " + name + (detail ? " :: " + detail : ""));
}

async function waitForData(mp, predicate, timeoutMs, label) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    const page = await mp.currentPage();
    last = await page.data();
    if (predicate(last)) return { page, data: last };
    await sleep(150);
  }
  throw new Error("Timed out waiting for " + label + "; view=" + (last && last.view) + " error=" + (last && last.errorMessage) + " code=" + (last && last.errorCode));
}

(async () => {
  let mp;
  try {
    fs.mkdirSync(EVIDENCE, { recursive: true });
    const fixture = fs.readFileSync(path.join(ROOT, "tests", "fixtures", "video", "mock-frame-320x212.rgba"));
    assert.equal(fixture.length, WIDTH * HEIGHT * 4);
    mp = await automator.connect({ wsEndpoint: "ws://127.0.0.1:" + (process.env.WX_AUTO_PORT || "9427") });
    mp.on("exception", (entry) => exceptions.push(entry));
    const installed = await mp.evaluate((args) => {
      const fs = wx.getFileSystemManager();
      const base = wx.env.USER_DATA_PATH;
      const source = base + "/video-mock-source.mp4";
      const recorded = base + "/video-mock-recorded.mp4";
      const merged = base + "/video-mock-merged.mp4";
      function writeBytes(filePath, bytes) {
        if (typeof bytes === "string") bytes = wx.base64ToArrayBuffer(bytes);
        fs.writeFileSync(filePath, bytes);
      }
      writeBytes(source, new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]).buffer);
      writeBytes(recorded, new Uint8Array(3072).buffer);
      writeBytes(merged, new Uint8Array(2048).buffer);
      const G = globalThis.__videoMock = {
        width: args.width, height: args.height, duration: 1, fps: 25, totalFrames: args.frames,
        source, recorded, merged, rgba: new Uint8Array(wx.base64ToArrayBuffer(args.frameBase64)),
        originals: {}, recorderFrames: 0, decoderStarts: 0, decoderStops: 0, hasAudio: null,
        tracks: [], containerExported: false, savedPath: ""
      };
      ["getVideoInfo", "createVideoDecoder", "createMediaRecorder", "createMediaContainer", "saveVideoToPhotosAlbum", "getDeviceInfo", "getAppBaseInfo"].forEach(function (name) {
        G.originals[name] = wx[name];
      });
      const oldDevice = wx.getDeviceInfo();
      const oldBase = wx.getAppBaseInfo();
      wx.getDeviceInfo = function () { return Object.assign({}, oldDevice, { platform: "ios" }); };
      wx.getAppBaseInfo = function () { return Object.assign({}, oldBase, { SDKVersion: "3.18.3" }); };
      wx.getVideoInfo = function (options) {
        options.success({ path: G.source, width: G.width, height: G.height, duration: G.duration, fps: G.fps, type: "video/mp4" });
      };
      wx.createVideoDecoder = function () {
        let index = 0;
        const ended = [];
        G.decoderStarts++;
        return {
          on: function (event, cb) { if (event === "ended") ended.push(cb); return this; },
          start: function () { return Promise.resolve(); },
          getFrameData: function () {
            if (index < G.totalFrames) {
              const i = index++;
              const copy = new Uint8Array(G.rgba);
              return { data: copy.buffer, width: G.width, height: G.height, pkPts: i * 40000, pts: i * 40000 };
            }
            ended.forEach(function (cb) { cb(); });
            return null;
          },
          stop: function () { G.decoderStops++; },
          remove: function () {}
        };
      };
      wx.createMediaRecorder = function (canvas) {
        G.recorderStarts = (G.recorderStarts || 0) + 1;
        G.canvas = { width: canvas.width, height: canvas.height };
        G.recorderStarted = false;
        return {
          on: function () {},
          start: function () { G.recorderStarted = true; return Promise.resolve(); },
          requestFrame: function (cb) { G.recorderFrames++; if (cb) Promise.resolve().then(cb); return Promise.resolve(); },
          stop: function () { return Promise.resolve({ tempFilePath: G.recorded }); },
          destroy: function () { G.recorderDestroyed = true; }
        };
      };
      wx.createMediaContainer = function () {
        return {
          extractDataSource: function (options) {
            const tracks = /\/source\.mp4$/.test(options.source) || options.source === G.source
              ? [{ kind: "video" }, { kind: "audio", sampleRate: 48000 }]
              : [{ kind: "video" }];
            return Promise.resolve({ tracks });
          },
          addTrack: function (track) { G.tracks.push(track.kind); },
          export: function () { G.containerExported = true; return Promise.resolve({ tempFilePath: G.merged }); },
          destroy: function () { G.containerDestroyed = true; }
        };
      };
      wx.saveVideoToPhotosAlbum = function (options) {
        G.savedPath = options.filePath;
        setTimeout(function () { options.success({ errMsg: "saveVideoToPhotosAlbum:ok" }); }, 20);
      };
      wx.clearStorageSync();
      try { fs.rmdirSync(base + "/workspace", true); } catch (error) {}
      return { source, recorded, merged };
    }, { frameBase64: fixture.toString("base64"), width: WIDTH, height: HEIGHT, frames: FRAMES });

    let page = await mp.reLaunch("/pages/index/index");
    let state = await waitForData(mp, (d) => d.view === "home" && d.videoSupported === true, 5000, "mocked device home");
    page = state.page;
    await mp.evaluate(() => getCurrentPages().slice(-1)[0].onAcknowledge());
    state = await waitForData(mp, (d) => d.rightsAck === true, 2000, "rights acknowledgement");
    await mp.screenshot({ path: path.join(EVIDENCE, "video-mock-home.png") });
    record("video entry becomes enabled with mock real-device capability", "entryTag=" + state.data.videoEntryTag);

    await mp.evaluate((source) => getCurrentPages().slice(-1)[0].startVideoWorkflow({
      tempFilePath: source, size: 271360, width: 320, height: 212, duration: 1
    }), installed.source);
    state = await waitForData(mp, (d) => d.view === "review" || d.view === "failed", 15000, "mock video detection");
    assert.equal(state.data.view, "review", "mock detection failed: " + state.data.errorMessage);
    assert.equal(state.data.isVideo, true);
    assert.ok(state.data.regionCount >= 1, "the owned frame should yield one automatic region");
    assert.match(state.data.sourceUrl, /preview-\d+\.png$/);
    assert.equal(state.data.videoTimeChips.length, 2);
    assert.equal(state.data.regionRanges.length, 1);
    assert.deepEqual([state.data.regionRanges[0].startText, state.data.regionRanges[0].endText], ["0", "1"]);
    await mp.screenshot({ path: path.join(EVIDENCE, "video-mock-review.png") });
    record("video sampled-frame review uses real detector and keeps the video flag", "regions=" + state.data.regionCount);

    const activePreviewSec = state.data.videoTimeChips[state.data.videoTimeChips.length - 1].timeSec;
    await mp.evaluate((sec) => getCurrentPages().slice(-1)[0].onPickPreviewTime({ currentTarget: { dataset: { sec } } }), activePreviewSec);
    state = await waitForData(mp, (d) => Math.abs(d.reviewTimeSec - activePreviewSec) < 0.001, 2000, "last reference time");
    assert.equal(state.data.boxes.length, 1);
    assert.equal(state.data.videoTimeChips.filter((chip) => chip.selected)[0].timeSec, activePreviewSec);
    record("switching the reference time updates active boxes", activePreviewSec + "s");

    await mp.evaluate(() => {
      const p = getCurrentPages().slice(-1)[0];
      let id = p.data.regionRanges[0].id;
      p.onRangeBlur({ currentTarget: { dataset: { id, field: "start" } }, detail: { value: "0.2" } });
      id = p.data.regionRanges[0].id;
      p.onRangeBlur({ currentTarget: { dataset: { id, field: "end" } }, detail: { value: "0.9" } });
      return true;
    });
    state = await waitForData(mp, (d) => d.regionRanges[0].startText === "0.2" && d.regionRanges[0].endText === "0.9", 2000, "edited time range");
    assert.equal(state.data.boxes.length, 1, "the last reference time is inside 0.2–0.9");
    const timedTask = await mp.evaluate(() => {
      const t = wx.getStorageSync("jingyin.task.v1");
      const v = t.masks.filter((item) => item.id === t.currentMaskId)[0];
      return { versionCount: t.masks.length, change: v.change, startSec: v.regions[0].startSec, endSec: v.regions[0].endSec };
    });
    assert.equal(timedTask.versionCount, 3);
    assert.equal(timedTask.change, "user-time");
    assert.deepEqual([timedTask.startSec, timedTask.endSec], [0.2, 0.9]);
    record("editing start/end seconds creates a new timed mask version", "0.2–0.9s");

    await mp.evaluate(() => getCurrentPages().slice(-1)[0].onPickPreviewTime({ currentTarget: { dataset: { sec: 0 } } }));
    state = await waitForData(mp, (d) => d.reviewTimeSec === 0, 2000, "reference time 0");
    assert.equal(state.data.boxes.length, 0, "0s is outside the edited active range");
    record("a clean time outside the active range shows no repair box");
    await mp.evaluate((sec) => getCurrentPages().slice(-1)[0].onPickPreviewTime({ currentTarget: { dataset: { sec } } }), activePreviewSec);
    state = await waitForData(mp, (d) => Math.abs(d.reviewTimeSec - activePreviewSec) < 0.001, 2000, "back to active reference");

    await (await state.page.$(".confirm-btn")).tap();
    state = await waitForData(mp, (d) => d.view === "ready" || d.view === "failed", 45000, "mock video processing done");
    assert.equal(state.data.view, "ready", "mock processVideo failed: " + state.data.errorMessage + " / " + state.data.errorCode);
    const task = await mp.evaluate(() => wx.getStorageSync("jingyin.task.v1"));
    assert.equal(task.media.type, "video");
    assert.equal(task.output.format, "mp4");
    assert.equal(task.output.hasAudio, true);
    assert.equal(task.output.validated, true);
    assert.equal(task.output.width, WIDTH);
    assert.equal(task.output.height, HEIGHT);
    assert.equal(task.output.durationSec, 1);
    assert.equal(task.output.bytes, 2048, "with audio the merged export is the final file");
    const mock = await mp.evaluate(() => globalThis.__videoMock);
    assert.equal(mock.recorderStarted, true);
    assert.equal(mock.recorderFrames, FRAMES);
    assert.equal(mock.recorderDestroyed, true);
    assert.equal(mock.containerExported, true);
    assert.equal(mock.containerDestroyed, true);
    assert.deepEqual(mock.tracks, ["video", "audio"]);
    assert.ok(mock.decoderStarts >= 2 && mock.decoderStops >= 2);
    await mp.screenshot({ path: path.join(EVIDENCE, "video-mock-ready.png") });
    record("mock video process applied the timed mask per frame, recorded via WebGL, merged audio and validated output", "frames=" + mock.recorderFrames);

    await (await state.page.$(".btn.primary")).tap();
    state = await waitForData(mp, (d) => d.view === "saved", 5000, "mock video saved");
    const saved = await mp.evaluate(() => ({
      task: wx.getStorageSync("jingyin.task.v1") || null,
      summaries: wx.getStorageSync("jingyin.summaries.v1") || [],
      dirs: (() => { try { return wx.getFileSystemManager().readdirSync(wx.env.USER_DATA_PATH + "/workspace"); } catch (e) { return []; } })(),
      savedPath: globalThis.__videoMock.savedPath
    }));
    assert.equal(saved.task, null);
    assert.deepEqual(saved.dirs, []);
    assert.match(saved.savedPath, /result\.mp4$/);
    assert.equal(saved.summaries[0].mediaType, "video");
    assert.equal(saved.summaries[0].format, "mp4");
    assert.equal(saved.summaries[0].outcome, "saved");
    assert.equal(JSON.stringify(saved.summaries[0]).includes("workspace"), false);
    record("mock video save uses saveVideoToPhotosAlbum and leaves only a video summary", "summary mediaType=video");

    await mp.screenshot({ path: path.join(EVIDENCE, "video-mock-saved.png") });
    await mp.evaluate(() => {
      const G = globalThis.__videoMock;
      if (G && G.originals) for (const name of Object.keys(G.originals)) wx[name] = G.originals[name];
      const fs = wx.getFileSystemManager();
      for (const name of ["video-mock-source.mp4", "video-mock-recorded.mp4", "video-mock-merged.mp4"]) {
        try { fs.unlinkSync(wx.env.USER_DATA_PATH + "/" + name); } catch (error) {}
      }
      try { fs.rmdirSync(wx.env.USER_DATA_PATH + "/workspace", true); } catch (error) {}
      wx.clearStorageSync();
      delete globalThis.__videoMock;
      return true;
    });
    await mp.reLaunch("/pages/index/index");
    record("mock adapters restored and simulator test state cleaned");
    const report = {
      generatedAt: new Date().toISOString(), type: "mock-platform-adapter-integration-test",
      note: "NOT real video encoding. VideoDecoder/MediaRecorder/MediaContainer/save were stubbed in simulator memory. The page state machine, detector, inpaint, real WebGL1 renderer and storage ran in the app.",
      ok: true, exceptionCount: exceptions.length, steps
    };
    fs.writeFileSync(path.join(EVIDENCE, "video-adapter-e2e.json"), JSON.stringify(report, null, 2), "utf8");
  } catch (error) {
    console.error("MOCK VIDEO E2E FAILED ::", error && (error.stack || error.message || error));
    try {
      if (mp) await mp.evaluate(() => {
        const G = globalThis.__videoMock;
        if (G && G.originals) for (const name of Object.keys(G.originals)) wx[name] = G.originals[name];
        try { wx.getFileSystemManager().rmdirSync(wx.env.USER_DATA_PATH + "/workspace", true); } catch (error) {}
        for (const name of ["video-mock-source.mp4", "video-mock-recorded.mp4", "video-mock-merged.mp4"]) { try { wx.getFileSystemManager().unlinkSync(wx.env.USER_DATA_PATH + "/" + name); } catch (error) {} }
        wx.clearStorageSync(); delete globalThis.__videoMock; return true;
      });
    } catch (cleanupError) {}
    process.exitCode = 1;
  } finally {
    if (mp) { try { await mp.disconnect(); } catch (error) {} }
    setTimeout(() => process.exit(process.exitCode || 0), 400);
  }
})();
