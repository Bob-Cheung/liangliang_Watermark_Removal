/*
 * Reproducible capability probe: in the Windows DevTools simulator the
 * video-related APIs exist, but MediaRecorder.start() is a debug stub.
 * This is not a real-device test and does not enable the video feature.
 */
const fs = require("fs");
const path = require("path");
const automator = require("miniprogram-automator");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  let mp;
  try {
    mp = await automator.connect({ wsEndpoint: "ws://127.0.0.1:" + (process.env.WX_AUTO_PORT || "9427") });
    await mp.evaluate(() => {
      globalThis.__videoProbe = { events: [] };
      try {
        const canvas = wx.createOffscreenCanvas({ type: "webgl", width: 64, height: 64 });
        globalThis.__videoProbe.webgl = !!canvas;
        globalThis.__videoProbe.webglContext = !!(canvas && canvas.getContext && canvas.getContext("webgl"));
        const recorder = wx.createMediaRecorder(canvas, { fps: 24, duration: 5, videoBitsPerSecond: 600, width: 64, height: 64 });
        globalThis.__videoProbe.recorderCreated = true;
        try {
          recorder.on("error", (event) => globalThis.__videoProbe.events.push({ type: "error-event", message: String(event && (event.errMsg || event.message || event)) }));
        } catch (error) {}
        try {
          const result = recorder.start();
          globalThis.__videoProbe.startReturnsPromise = !!(result && result.then);
          if (result && result.then) {
            result.then(
              () => globalThis.__videoProbe.events.push({ type: "start-resolved" }),
              (error) => globalThis.__videoProbe.events.push({ type: "start-rejected", message: String(error && (error.errMsg || error.message || error)) })
            );
          }
          setTimeout(() => {
            try { recorder.destroy(); globalThis.__videoProbe.events.push({ type: "destroyed" }); }
            catch (error) { globalThis.__videoProbe.events.push({ type: "destroy-failed" }); }
          }, 400);
        } catch (error) {
          globalThis.__videoProbe.events.push({ type: "start-threw", message: String(error && (error.errMsg || error.message || error)) });
        }
      } catch (error) {
        globalThis.__videoProbe.events.push({ type: "probe-error", message: String(error && (error.errMsg || error.message || error)) });
      }
    });
    await sleep(1800);
    const result = await mp.evaluate(() => {
      let device = {}, base = {};
      try { device = wx.getDeviceInfo(); base = wx.getAppBaseInfo(); } catch (error) {}
      return {
        platform: device.platform || "", model: device.model || "", brand: device.brand || "",
        system: base.system || "", sdkVersion: base.SDKVersion || "", wechatVersion: base.version || "",
        apis: {
          createVideoDecoder: typeof wx.createVideoDecoder,
          createMediaRecorder: typeof wx.createMediaRecorder,
          createMediaContainer: typeof wx.createMediaContainer,
          createOffscreenCanvas: typeof wx.createOffscreenCanvas
        },
        canIUse: {
          decoder: typeof wx.canIUse === "function" && wx.canIUse("createVideoDecoder"),
          recorder: typeof wx.canIUse === "function" && wx.canIUse("createMediaRecorder"),
          container: typeof wx.canIUse === "function" && wx.canIUse("createMediaContainer")
        },
        probe: globalThis.__videoProbe
      };
    });
    const report = {
      generatedAt: new Date().toISOString(),
      note: "Simulator capability probe only. The developer tools return a debug-stub rejection for MediaRecorder.start; real Android/iPhone video testing is still required.",
      ...result
    };
    fs.writeFileSync(path.resolve(__dirname, "../evidence/video-capability-probe.json"), JSON.stringify(report, null, 2), "utf8");
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    if (mp) { try { await mp.disconnect(); } catch (error) {} }
    setTimeout(() => process.exit(process.exitCode || 0), 100);
  }
})();
