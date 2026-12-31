/*
 * End-to-end run against the already-open WeChat DevTools simulator.
 * Prerequisites: automation port open (cli auto --auto-port 9427) and this
 * project compiled in the IDE. Test data and stubs are confined to the
 * simulator's in-memory wx APIs and local test storage.
 */
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const automator = require("miniprogram-automator");
const { PNG } = require("pngjs");
const diagCore = require("../miniprogram/core/diagnostics");

const ROOT = path.resolve(__dirname, "..");
const EVIDENCE = path.join(ROOT, "evidence");
const autoPort = process.env.WX_AUTO_PORT || "9427";
const steps = [];
const logs = [];
const exceptions = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function record(name, detail) {
  steps.push({ name, ok: true, detail: detail === undefined ? "" : detail });
  console.log("PASS " + name + (detail === undefined ? "" : " :: " + detail));
}

function screenshotPath(name) {
  return path.join(EVIDENCE, "e2e-" + name + ".png");
}

async function freshPage(mp) {
  return await mp.currentPage();
}

async function waitForData(mp, predicate, timeoutMs = 12000, label = "state") {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    const page = await mp.currentPage();
    last = await page.data();
    if (predicate(last)) return { page, data: last };
    await sleep(120);
  }
  throw new Error("Timed out waiting for " + label + "; last view=" + (last && last.view) + " error=" + (last && last.errorMessage));
}

async function waitPageData(page, predicate, timeoutMs = 4000, label = "page state") {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    last = await page.data();
    if (predicate(last)) return last;
    await sleep(100);
  }
  throw new Error("Timed out waiting for " + label + "; last path=" + (page && page.path) + " data=" + JSON.stringify(last).slice(0, 200));
}

async function tapText(page, selector, index = 0) {
  const deadline = Date.now() + 2500;
  let els;
  while (Date.now() < deadline) {
    els = index === 0 ? [await page.$(selector)] : await page.$$(selector);
    if (els[index]) {
      await els[index].tap();
      return;
    }
    await sleep(80);
  }
  throw new Error("element not found: " + selector + "[" + index + "]");
}

function assertNoForbiddenSummary(summary) {
  const text = JSON.stringify(summary);
  for (const forbidden of ["/workspace", "http://usr", "base64", "thumbnail", "mask", "sourcePath", "output", "watermark"]) {
    assert.equal(text.includes(forbidden), false, "summary leaked forbidden token: " + forbidden);
  }
}

async function installStubs(mp) {
  await mp.evaluate(() => {
    globalThis.__netCalls = [];
    globalThis.__netOriginals = {};
    for (const api of ["request", "uploadFile", "downloadFile", "connectSocket"]) {
      if (typeof wx[api] === "function") {
        globalThis.__netOriginals[api] = wx[api];
        wx[api] = function () { globalThis.__netCalls.push(api); return {}; };
      }
    }
    globalThis.__originalSaveAlbum = wx.saveImageToPhotosAlbum;
  });
}

async function restoreStubs(mp) {
  try {
    await mp.evaluate(() => {
      if (globalThis.__originalSaveAlbum) wx.saveImageToPhotosAlbum = globalThis.__originalSaveAlbum;
      if (globalThis.__netOriginals) {
        for (const api of Object.keys(globalThis.__netOriginals)) wx[api] = globalThis.__netOriginals[api];
      }
      return true;
    });
  } catch (error) {
    // The simulator can be gone after a crashed test; stubs live only in memory.
  }
}

(async () => {
  let mp;
  try {
    fs.mkdirSync(EVIDENCE, { recursive: true });
    mp = await automator.connect({ wsEndpoint: "ws://127.0.0.1:" + autoPort });
    mp.on("console", (entry) => logs.push(entry));
    mp.on("exception", (entry) => exceptions.push(entry));
    let ready = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const pageNow = await mp.currentPage();
        if (pageNow && pageNow.path) { ready = true; break; }
      } catch (error) {}
      await sleep(500);
    }
    assert.equal(ready, true, "simulator page did not become ready");
    await installStubs(mp);
    await mp.evaluate(() => {
      wx.clearStorageSync();
      try { wx.getFileSystemManager().rmdirSync(wx.env.USER_DATA_PATH + "/workspace", true); } catch (error) {}
      return true;
    });
    let page = await mp.reLaunch("/pages/index/index");
    let state = await waitForData(mp, (d) => d.view === "home" && d.demos && d.demos.length === 2, 8000, "fresh home");
    page = state.page;
    assert.equal(state.data.rightsAck, false);
    assert.equal(state.data.summaryCount, 0);
    record("fresh home is empty without prior authorization");
    await mp.screenshot({ path: screenshotPath("home") });

    // An unacknowledged tap must not start any task.
    await tapText(page, ".demo-card", 0);
    await sleep(350);
    state = await waitForData(mp, (d) => d.view === "home", 2000, "blocked without rights acknowledgement");
    assert.equal(state.data.rightsAck, false);
    assert.equal((await mp.evaluate(() => wx.getStorageSync("jingyin.task.v1") || null)), null);
    record("selection is blocked until the rights acknowledgement is given");
    await sleep(2300); // let the informational toast dismiss before the next screenshot

    await tapText(page, ".consent", 0);
    state = await waitForData(mp, (d) => d.rightsAck === true, 2000, "rights acknowledgement");
    record("rights acknowledgement persists locally");
    assert.equal(state.data.videoSupported, false);
    assert.equal(state.data.videoEntryTag, "需真机");
    assert.ok(await page.$(".wb-video-btn"), "video entry should be visible");
    await tapText(page, ".wb-video-btn", 0);
    await sleep(350);
    state = await waitForData(mp, (d) => d.view === "home", 2000, "gated video entry stays home");
    assert.equal(state.data.videoSupported, false);
    assert.equal((await mp.evaluate(() => wx.getStorageSync("jingyin.task.v1") || null)), null);
    record("video entry is visible but gated with a real-device explanation in DevTools");
    await sleep(2700);

    // Watermark-free control must stop at review with no confirmable region.
    await mp.evaluate(() => getCurrentPages().slice(-1)[0].startWorkflow("/assets/demo/ridge-clean.jpg", { origin: "demo" }));
    state = await waitForData(mp, (d) => d.view === "review", 5000, "clean control review");
    assert.equal(state.data.regionCount, 0);
    assert.equal(state.data.canConfirm, false);
    assert.match(state.data.hintText, /没有找到/);
    await mp.screenshot({ path: screenshotPath("review-no-watermark") });
    record("watermark-free control yields zero regions and disabled confirmation");
    await tapText(page, ".flow-link", 0);
    state = await waitForData(mp, (d) => d.view === "home" && d.summaryCount === 1, 3000, "cancel clean control");
    assert.equal(state.data.recentSummaries[0].outcomeText, "已取消");
    let storage = await mp.evaluate(() => ({
      task: wx.getStorageSync("jingyin.task.v1") || null,
      dirs: (() => { try { return wx.getFileSystemManager().readdirSync(wx.env.USER_DATA_PATH + "/workspace"); } catch (e) { return []; } })()
    }));
    assert.equal(storage.task, null);
    assert.deepEqual(storage.dirs, []);
    record("cancelling from review clears the task and working file");

    // Manual region editing: add via drag, exclude auto region, undo twice.
    await tapText(page, ".demo-card", 1);
    state = await waitForData(mp, (d) => d.view === "review", 8000, "coast review");
    assert.ok(state.data.regionCount >= 1);
    assert.ok(state.data.autoCount >= 1);
    await mp.screenshot({ path: screenshotPath("review") });
    await tapText(page, ".tool-btn", 0);
    await waitForData(mp, (d) => d.editMode === "add", 1000, "add mode");
    await sleep(250);
    const rect = await mp.evaluate(() => getCurrentPages().slice(-1)[0]._stageRect);
    assert.ok(rect && rect.width > 50 && rect.height > 50, "stage rect measured");
    const layer = await page.$(".mask-layer");
    const p1 = { clientX: rect.left + rect.width * 0.18, clientY: rect.top + rect.height * 0.22, identifier: 1 };
    const p2 = { clientX: rect.left + rect.width * 0.30, clientY: rect.top + rect.height * 0.35, identifier: 1 };
    const p3 = { clientX: rect.left + rect.width * 0.38, clientY: rect.top + rect.height * 0.44, identifier: 1 };
    await layer.touchstart({ touches: [p1], changedTouches: [p1] });
    await layer.touchmove({ touches: [p2], changedTouches: [p2] });
    await layer.touchend({ touches: [], changedTouches: [p3] });
    state = await waitForData(mp, (d) => d.view === "review" && d.manualCount === 1, 2000, "manual add");
    assert.equal(state.data.autoCount, 1);
    assert.equal(state.data.maskStatus, "已人工调整");
    assert.equal(state.data.canUndoMask, true);
    record("drag adds a user rectangle as a new mask version");
    await tapText(page, ".tool-btn", 1);
    await waitForData(mp, (d) => d.editMode === "remove", 1000, "remove mode");
    await sleep(250); // let measureStage refresh the photo rect after entering exclude mode
    const autoBox = await page.$(".mask-box.auto-box");
    assert.ok(autoBox, "automatic green region should exist");
    const boxOffset = await autoBox.offset();
    const boxSize = await autoBox.size();
    const maskLayer = await page.$(".mask-layer");
    const centerTouch = {
      clientX: boxOffset.left + Number(boxSize.width) / 2,
      clientY: boxOffset.top + Number(boxSize.height) / 2,
      identifier: 1
    };
    // Reproduce the real touch path, not a synthetic element.tap(): start and
    // end on the overlay layer as a finger would on the green region.
    await maskLayer.touchstart({ touches: [centerTouch], changedTouches: [centerTouch] });
    await sleep(40);
    await maskLayer.touchmove({ touches: [Object.assign({}, centerTouch, { clientY: centerTouch.clientY + 30 })], changedTouches: [Object.assign({}, centerTouch, { clientY: centerTouch.clientY + 30 })] });
    await maskLayer.touchend({ touches: [], changedTouches: [Object.assign({}, centerTouch, { clientY: centerTouch.clientY + 30 })] });
    await sleep(250);
    state = await page.data();
    assert.equal(state.regionCount, 2, "a moved touch must not exclude a region");
    assert.equal(state.editMode, "remove");
    await maskLayer.touchstart({ touches: [centerTouch], changedTouches: [centerTouch] });
    await sleep(40);
    await maskLayer.touchend({ touches: [], changedTouches: [centerTouch] });
    state = await waitForData(mp, (d) => d.regionCount === 1 && d.manualCount === 1, 2000, "auto region excluded");
    assert.equal(state.data.autoCount, 0);
    assert.equal(state.data.editMode, "none");
    record("a real touch on an automatic green region in exclude mode removes only that region", "drag guard also verified");
    await tapText(page, ".tool-btn", 2);
    state = await waitForData(mp, (d) => d.regionCount === 2 && d.autoCount === 1, 2000, "first undo");
    await tapText(page, ".tool-btn", 2);
    state = await waitForData(mp, (d) => d.regionCount === 1 && d.manualCount === 0, 2000, "second undo");
    assert.equal(state.data.maskStatus, "自动识别");
    assert.equal(state.data.canUndoMask, false);
    record("undo returns to the exact automatic version without mutating history");
    await mp.screenshot({ path: screenshotPath("review-edited") });
    await tapText(page, ".flow-link", 0);
    await waitForData(mp, (d) => d.view === "home" && d.summaryCount === 2, 3000, "cancel edited coast");
    storage = await mp.evaluate(() => ({
      task: wx.getStorageSync("jingyin.task.v1") || null,
      dirs: (() => { try { return wx.getFileSystemManager().readdirSync(wx.env.USER_DATA_PATH + "/workspace"); } catch (e) { return []; } })()
    }));
    assert.equal(storage.task, null);
    assert.deepEqual(storage.dirs, []);
    record("cancel after edits still removes all working files");

    // Main ridge flow: interrupt in-flight, adjust, retry, ready, undo, ready again.
    await tapText(page, ".demo-card", 0);
    state = await waitForData(mp, (d) => d.view === "review" && d.regionCount >= 1, 8000, "ridge review");
    await tapText(page, ".confirm-btn", 0);
    state = await waitForData(mp, (d) => d.view === "processing", 2000, "processing begun");
    await sleep(10);
    const hidden = await mp.evaluate(() => {
      const p = getCurrentPages().slice(-1)[0];
      const before = p._active && p._active.state;
      p.onHide();
      return { before, after: wx.getStorageSync("jingyin.task.v1").state };
    });
    assert.equal(hidden.before, "processing");
    assert.equal(hidden.after, "interrupted");
    await sleep(500);
    await mp.evaluate(() => getCurrentPages().slice(-1)[0].onShow());
    state = await waitForData(mp, (d) => d.view === "interrupted", 3000, "interrupted view");
    assert.equal(state.data.errorCode, "INTERRUPTED");
    assert.equal(state.data.canAdjust, true);
    assert.match(state.data.failedTitle, /中断/);
    await mp.screenshot({ path: screenshotPath("interrupted") });
    record("backgrounding during repair marks the task interrupted, never successful");
    await tapText(page, ".btn.secondary", 0);
    state = await waitForData(mp, (d) => d.view === "review", 3000, "adjust after interruption");
    record("interrupted repair can return to mask review");
    await tapText(page, ".confirm-btn", 0);
    state = await waitForData(mp, (d) => d.view === "ready", 15000, "first ready");
    const task = await mp.evaluate(() => wx.getStorageSync("jingyin.task.v1"));
    assert.equal(task.state, "ready");
    assert.equal(task.classification, "auto");
    assert.ok(task.output && task.output.validated);
    const resultBase64 = await mp.evaluate((filePath) => new Promise((resolve, reject) => {
      wx.getFileSystemManager().readFile({ filePath, encoding: "base64", success: (res) => resolve(res.data), fail: reject });
    }), task.output.path);
    const resultBuffer = Buffer.from(resultBase64, "base64");
    const resultPng = PNG.sync.read(resultBuffer);
    assert.equal(resultPng.width, 1280);
    assert.equal(resultPng.height, 853);
    fs.writeFileSync(path.join(EVIDENCE, "e2e-ridge-result.png"), resultBuffer);
    await mp.screenshot({ path: screenshotPath("result") });
    record("end-side repair returns a validated 1280x853 PNG", "bytes=" + resultBuffer.length + " elapsedMs=" + task.elapsedMs);
    await mp.evaluate(() => getCurrentPages().slice(-1)[0].onToggleOriginal());
    state = await waitForData(mp, (d) => d.compareOriginal === true, 1000, "original comparison");
    assert.equal(state.data.compareOriginal, true);
    await mp.evaluate(() => getCurrentPages().slice(-1)[0].onToggleOriginal());
    record("result can toggle to the original for comparison");
    await tapText(page, ".result-actions .text-button", 0);
    state = await waitForData(mp, (d) => d.view === "review", 2000, "undo to review");
    let afterUndo = await mp.evaluate(() => {
      const t = wx.getStorageSync("jingyin.task.v1");
      let exists = true;
      try { wx.getFileSystemManager().accessSync(t.media.sourcePath + ".should-not-exist"); } catch (e) {}
      return { state: t.state, output: t.output, tempOutputExists: (() => { try { wx.getFileSystemManager().accessSync(t.output ? t.output.path : "http://usr/none"); return true; } catch (e) { return false; } })() };
    });
    assert.equal(afterUndo.state, "review");
    assert.equal(afterUndo.output, null);
    record("undo invalidates the generated result and returns to review");
    await tapText(page, ".confirm-btn", 0);
    state = await waitForData(mp, (d) => d.view === "ready", 15000, "second ready");
    record("repair can be re-run after undo");

    // Save failures are recoverable and never delete the pending result.
    await mp.evaluate(() => { wx.saveImageToPhotosAlbum = function () {}; });
    await tapText(page, ".btn.primary", 0);
    state = await waitForData(mp, (d) => !!d.saveError, 5000, "save hang timeout");
    assert.equal(state.data.view, "ready");
    assert.equal(state.data.saving, false);
    assert.equal(state.data.saveErrorCode, "ALBUM_SAVE_FAILED");
    let liveTask = await mp.evaluate(() => wx.getStorageSync("jingyin.task.v1"));
    assert.equal(liveTask.state, "ready");
    assert.ok(liveTask.output && liveTask.output.validated);
    record("a hung simulator save callback is shown as a recoverable save failure");
    await mp.evaluate(() => {
      wx.saveImageToPhotosAlbum = function (options) {
        setTimeout(() => options.fail({ errMsg: "saveImageToPhotosAlbum:fail auth deny" }), 25);
      };
    });
    await tapText(page, ".btn.primary", 0);
    state = await waitForData(mp, (d) => d.saveErrorCode === "ALBUM_PERMISSION_DENIED", 3000, "permission denied");
    assert.equal(state.data.view, "ready");
    assert.ok(await state.page.$(".permission-link"));
    await mp.screenshot({ path: screenshotPath("save-error") });
    record("album permission denial is explained and keeps the result for retry");

    // Simulate the success callback (no real album in DevTools automation) and
    // verify the application's terminal side effects.
    await mp.evaluate(() => {
      wx.saveImageToPhotosAlbum = function (options) {
        setTimeout(() => options.success({ errMsg: "saveImageToPhotosAlbum:ok" }), 20);
      };
    });
    await tapText(page, ".btn.primary", 0);
    state = await waitForData(mp, (d) => d.view === "saved", 5000, "saved view");
    let savedState = await mp.evaluate(() => ({
      task: wx.getStorageSync("jingyin.task.v1") || null,
      summaries: wx.getStorageSync("jingyin.summaries.v1") || [],
      dirs: (() => { try { return wx.getFileSystemManager().readdirSync(wx.env.USER_DATA_PATH + "/workspace"); } catch (e) { return []; } })()
    }));
    assert.equal(savedState.task, null);
    assert.deepEqual(savedState.dirs, []);
    const lastSummary = savedState.summaries[0];
    assert.equal(lastSummary.outcome, "saved");
    assert.equal(lastSummary.classification, "auto");
    assert.equal(lastSummary.errorCode, "");
    assertNoForbiddenSummary(lastSummary);
    assert.equal(state.data.summaryCount, 3);
    await mp.screenshot({ path: screenshotPath("saved") });
    record("successful save clears work files and leaves only a sanitized summary", "saved count=" + state.data.summaryCount);
    await tapText(page, ".saved-actions .btn.primary", 0);
    state = await waitForData(mp, (d) => d.view === "home", 2000, "home after saved");
    record("saved view can return to the home workbench");

    // Records page and one-click clear (with an inline confirmation).
    let recordsPage = await mp.navigateTo("/pages/records/index");
    await sleep(350);
    let records = await recordsPage.data();
    assert.equal(records.count, 3);
    await mp.screenshot({ path: screenshotPath("records") });
    await tapText(recordsPage, ".clear-btn", 0);
    records = await waitPageData(recordsPage, (d) => d.confirmingClear === true, 2500, "clear confirmation");
    await tapText(recordsPage, ".clear-confirm-btn", 0);
    records = await waitPageData(recordsPage, (d) => d.count === 0 && d.confirmingClear === false, 2500, "records cleared");
    let clearedStore = [];
    for (let retry = 0; retry < 10; retry++) {
      clearedStore = await mp.evaluate(() => wx.getStorageSync("jingyin.summaries.v1") || []);
      if (clearedStore.length === 0) break;
      await sleep(100);
    }
    assert.equal(clearedStore.length, 0);
    await mp.screenshot({ path: screenshotPath("records-empty") });
    await mp.navigateBack();
    await sleep(350);
    record("records list shows only sanitized summaries and clears on confirmation");

    // Diagnostics: enable from settings, run a repair, inspect the local queue.
    let settingsPage = await mp.navigateTo("/pages/settings/index");
    await sleep(350);
    const sw = await settingsPage.$("switch");
    assert.ok(sw);
    await sw.tap();
    let settingsData = await waitPageData(settingsPage, (d) => d.diagnosticsEnabled === true, 2500, "diagnostics on");
    assert.equal(settingsData.hasRemoteDiag, false);
    await sleep(2300); // allow the enabling toast to dismiss before capturing settings
    await mp.screenshot({ path: screenshotPath("settings") });
    await mp.navigateBack();
    await sleep(300);
    page = await freshPage(mp);
    assert.equal((await page.data()).diagnosticsEnabled, true);
    await tapText(page, ".demo-card", 0);
    await waitForData(mp, (d) => d.view === "review", 8000, "diagnostic run review");
    await tapText(page, ".confirm-btn", 0);
    await waitForData(mp, (d) => d.view === "ready", 15000, "diagnostic run ready");
    let queue = await mp.evaluate(() => wx.getStorageSync("jingyin.diag.queue.v1") || []);
    assert.ok(queue.length >= 2);
    for (const entry of queue) {
      const payload = entry.payload;
      for (const key of Object.keys(payload)) assert.equal(diagCore.isAllowedField(key), true, "unexpected diagnostic key " + key);
      const text = JSON.stringify(payload);
      for (const bad of ["http://", "wxfile:", ".jpg", ".png", "mask", "watermark", "sourcePath", "filename", "base64"]) {
        assert.equal(text.includes(bad), false, "diagnostic leaked " + bad);
      }
    }
    assert.ok(queue.some((q) => q.payload.event === "repair_ok"));
    assert.ok(queue.some((q) => q.payload.event === "detect_ok"));
    record("diagnostics queue contains only allow-listed anonymous event fields", "events=" + queue.map((q) => q.payload.event).join(","));

    // 24h expiry at next launch: mutate only the simulator's test task clock.
    await mp.evaluate(() => {
      const t = wx.getStorageSync("jingyin.task.v1");
      t.expiresAt = Date.now() - 1;
      wx.setStorageSync("jingyin.task.v1", t);
    });
    page = await mp.reLaunch("/pages/index/index");
    state = await waitForData(mp, (d) => d.view === "home" && d.summaryCount === 1, 5000, "expired launch cleanup");
    assert.match(state.data.homeNotice, /超过 24 小时/);
    storage = await mp.evaluate(() => ({
      task: wx.getStorageSync("jingyin.task.v1") || null,
      summaries: wx.getStorageSync("jingyin.summaries.v1") || [],
      dirs: (() => { try { return wx.getFileSystemManager().readdirSync(wx.env.USER_DATA_PATH + "/workspace"); } catch (e) { return []; } })()
    }));
    assert.equal(storage.task, null);
    assert.deepEqual(storage.dirs, []);
    assert.equal(storage.summaries[0].outcome, "expired");
    record("missed 24h expiry is swept on next launch and summarized as expired");

    settingsPage = await mp.navigateTo("/pages/settings/index");
    await sleep(300);
    await (await settingsPage.$("switch")).tap();
    await waitPageData(settingsPage, (d) => d.diagnosticsEnabled === false, 2500, "diagnostics off");
    assert.deepEqual(await mp.evaluate(() => wx.getStorageSync("jingyin.diag.queue.v1") || []), []);
    await mp.navigateBack();
    await sleep(250);
    record("turning diagnostics off clears its local queue");

    const netCalls = await mp.evaluate(() => globalThis.__netCalls || []);
    assert.deepEqual(netCalls, []);
    record("no network API was invoked across select, detect, edit, repair, save and navigation");
    assert.equal(exceptions.length, 0, "uncaught exceptions occurred: " + JSON.stringify(exceptions.slice(0, 2)));
    record("no uncaught app exception was observed");
  } catch (error) {
    record("E2E FAILED", (error && error.message ? error.message : String(error)) + " @ " + ((error && error.stack || "").split("\n")[1] || "").trim());
    steps[steps.length - 1].ok = false;
    process.exitCode = 1;
  } finally {
    if (mp) {
      await restoreStubs(mp);
      try { await mp.disconnect(); } catch (error) {}
    }
    fs.writeFileSync(path.join(EVIDENCE, "simulator-e2e.json"), JSON.stringify({
      generatedAt: new Date().toISOString(),
      environment: "WeChat DevTools 2.02.2612020 / base library 3.18.3 / devtools simulator; album save success is API-stubbed because DevTools has no real album in automation",
      ok: !steps.some((s) => !s.ok),
      steps,
      consoleLogCount: logs.length,
      exceptionCount: exceptions.length,
      exceptions: exceptions.slice(0, 5)
    }, null, 2), "utf8");
    setTimeout(() => process.exit(process.exitCode || 0), 200);
  }
})();
