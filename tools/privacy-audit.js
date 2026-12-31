/*
 * Dynamic privacy/EXIF audit in the WeChat DevTools simulator.
 * A GPS-tagged owned JPEG is put into USER_DATA_PATH, processed with the real
 * canvas + detector + repair path, and the exported PNG bytes are inspected.
 * The workflow is cancelled afterwards so no test source or summary remains.
 */
const fs = require("fs");
const path = require("path");
const automator = require("miniprogram-automator");
const { PNG } = require("pngjs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ROOT = path.resolve(__dirname, "..");
const fixtures = path.join(ROOT, "tests", "fixtures", "privacy", "gps_ridge.jpg");
const EVIDENCE = path.join(ROOT, "evidence");

async function waitFor(mp, predicate, timeoutMs, label) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    const page = await mp.currentPage();
    last = await page.data();
    if (predicate(last)) return { page, data: last };
    await sleep(120);
  }
  throw new Error("Timed out waiting for " + label + "; last view=" + (last && last.view));
}

function pngChunks(buffer) {
  const chunks = [];
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    chunks.push({ type, length });
    offset += 12 + length;
  }
  return chunks;
}

(async () => {
  let mp;
  try {
    mp = await automator.connect({ wsEndpoint: "ws://127.0.0.1:" + (process.env.WX_AUTO_PORT || "9427") });
    await mp.evaluate(() => {
      wx.clearStorageSync();
      try { wx.getFileSystemManager().rmdirSync(wx.env.USER_DATA_PATH + "/workspace", true); } catch (error) {}
      return true;
    });
    const base64 = fs.readFileSync(fixtures).toString("base64");
    await mp.evaluate((b64) => {
      const fs = wx.getFileSystemManager();
      const target = wx.env.USER_DATA_PATH + "/qa-gps-ridge.jpg";
      fs.writeFileSync(target, wx.base64ToArrayBuffer(b64));
      return true;
    }, base64);
    await mp.reLaunch("/pages/index/index");
    await waitFor(mp, (d) => d.view === "home", 4000, "home");
    await mp.evaluate(() => getCurrentPages().slice(-1)[0].startWorkflow(wx.env.USER_DATA_PATH + "/qa-gps-ridge.jpg", { origin: "album" }));
    let state = await waitFor(mp, (d) => d.view === "review", 8000, "review");
    if (state.data.regionCount < 1) throw new Error("Expected GPS fixture watermark region to be detected");
    await (await state.page.$(".confirm-btn")).tap();
    state = await waitFor(mp, (d) => d.view === "ready" || d.view === "failed", 15000, "result");
    if (state.data.view !== "ready") throw new Error("GPS fixture processing failed: " + state.data.errorMessage);
    const task = await mp.evaluate(() => wx.getStorageSync("jingyin.task.v1"));
    const outputBase64 = await mp.evaluate((filePath) => new Promise((resolve, reject) => {
      wx.getFileSystemManager().readFile({ filePath, encoding: "base64", success: (res) => resolve(res.data), fail: reject });
    }), task.output.path);
    const output = Buffer.from(outputBase64, "base64");
    fs.writeFileSync(path.join(EVIDENCE, "privacy-gps-result.png"), output);
    const png = PNG.sync.read(output);
    const chunks = pngChunks(output);
    const text = output.toString("latin1");
    const audit = {
      generatedAt: new Date().toISOString(),
      environment: "WeChat DevTools simulator, real app canvas/detector/diffusion pipeline",
      fixture: {
        path: "tests/fixtures/privacy/gps_ridge.jpg",
        bytes: fs.statSync(fixtures).size,
        exifMake: "JingyinQA",
        exifGps: "N 30°15′00″ E 120°10′00″"
      },
      output: {
        path: "evidence/privacy-gps-result.png",
        bytes: output.length,
        pngWidth: png.width,
        pngHeight: png.height,
        pngChunks: chunks.map((c) => c.type),
        containsEXIFMarker: /eXIf/i.test(chunks.map((c) => c.type).join(",")),
        containsQaMake: text.includes("JingyinQA"),
        containsExifWord: text.includes("Exif")
      }
    };
    if (png.width !== 1280 || png.height !== 853) throw new Error("Output dimensions changed");
    if (audit.output.containsEXIFMarker || audit.output.containsQaMake || audit.output.containsExifWord) throw new Error("EXIF-like metadata found in output PNG");
    fs.writeFileSync(path.join(EVIDENCE, "privacy-audit.json"), JSON.stringify(audit, null, 2), "utf8");
    console.log(JSON.stringify(audit, null, 2));
    // Clean up this QA flow and the injected file; leave no task/summary traces.
    await mp.evaluate(() => {
      const page = getCurrentPages().slice(-1)[0];
      if (page && page._active) page.finishActive("cancelled", "");
      try { wx.getFileSystemManager().unlinkSync(wx.env.USER_DATA_PATH + "/qa-gps-ridge.jpg"); } catch (error) {}
      wx.clearStorageSync();
      try { wx.getFileSystemManager().rmdirSync(wx.env.USER_DATA_PATH + "/workspace", true); } catch (error) {}
      return true;
    });
    await mp.reLaunch("/pages/index/index");
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    if (mp) { try { await mp.disconnect(); } catch (error) {} }
    setTimeout(() => process.exit(process.exitCode || 0), 350);
  }
})();
