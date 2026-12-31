/* Recomputable benchmark measurement for the owned synthetic fixtures. */
const fs = require("fs");
const path = require("path");
const { PNG } = require("pngjs");
const h = require("../tests/helpers/images");
const detector = require("../miniprogram/core/detector");
const maskCore = require("../miniprogram/core/mask");
const { inpaintSync } = require("../miniprogram/core/inpaint");
const { POLICY } = require("../miniprogram/core/policy");

const outDir = path.resolve(__dirname, "../evidence/benchmark");
fs.mkdirSync(outDir, { recursive: true });

const rows = [];
for (const sample of h.loadBenchmark()) {
  const analysis = h.analysisPixels(sample.rgba, sample.width, sample.height, POLICY.detector.analysisEdge);
  const detectStart = Date.now();
  const detected = detector.analyzeRgba(analysis.rgba, analysis.width, analysis.height, { includeMask: true });
  const detectMs = Date.now() - detectStart;
  const truth = h.normalizedTruthBoxes(sample);
  const rowsTruth = truth.map((t) => {
    const best = detected.regions.reduce((best, r) => (h.iou(r.box, t) > best ? h.iou(r.box, t) : best), 0);
    return Math.round(best * 1000) / 1000;
  });
  const row = {
    id: sample.id,
    category: sample.category,
    group: sample.group,
    expected: sample.expected,
    dimensions: sample.width + "x" + sample.height,
    analysisDimensions: analysis.width + "x" + analysis.height,
    truthRegionCount: truth.length,
    detectedRegionCount: detected.regions.length,
    truthBestIoU: rowsTruth,
    detectionMs: detectMs,
    detectorVersion: POLICY.detector.version
  };
  if (detected.regions.length && sample.id !== "ridge_clean_control") {
    const version = maskCore.createAutoVersion(detected.regions, 1);
    const hole = maskCore.buildHoleMask(version, {
      width: sample.width,
      height: sample.height,
      analysisWidth: analysis.width,
      analysisHeight: analysis.height,
      strokeMask: detected.strokeMask
    });
    const inputCopy = Buffer.from(sample.rgba);
    const repaintStart = Date.now();
    const stats = inpaintSync(sample.rgba, sample.width, sample.height, [], {
      holeMask: hole.mask,
      relaxIterations: POLICY.inpainter.relaxIterations
    }).stats;
    const inpaintMs = Date.now() - repaintStart;
    let outsideChanged = 0;
    for (let i = 0; i < hole.mask.length; i++) {
      if (hole.mask[i]) continue;
      for (let k = 0; k < 4; k++) if (sample.rgba[i * 4 + k] !== inputCopy[i * 4 + k]) outsideChanged++;
    }
    const before = h.meanAbsErrorInMask(inputCopy, sample.cleanRgba, hole.mask);
    const after = h.meanAbsErrorInMask(sample.rgba, sample.cleanRgba, hole.mask);
    const outFile = path.join(outDir, sample.id + "__result.png");
    const png = new PNG({ width: sample.width, height: sample.height });
    png.data = sample.rgba;
    fs.writeFileSync(outFile, PNG.sync.write(png));
    Object.assign(row, {
      maskPixels: hole.count,
      maskRadius: hole.radius,
      inputMaskMae: Math.round(before * 100) / 100,
      resultMaskMae: Math.round(after * 100) / 100,
      maskMaeReductionPercent: Math.round((1 - after / before) * 1000) / 10,
      outsideMaskChangedBytes: outsideChanged,
      inpaintMs,
      inpaintIterations: stats.iterations,
      inpaintGroups: stats.groups,
      inpaintMethod: stats.method,
      inpaintVersion: POLICY.inpainter.version,
      resultImage: "evidence/benchmark/" + path.basename(outFile)
    });
  }
  rows.push(row);
}

const report = {
  generatedAt: new Date().toISOString(),
  note: "Synthetic, owned fixtures measured in Node using the same pure modules as the mini program. These are proxy metrics, not a substitute for human blind review on real devices.",
  policyVersion: POLICY.version,
  environment: "Node " + process.version + " (recomputable pure modules)",
  rows
};
fs.writeFileSync(path.resolve(__dirname, "../evidence/benchmark-results.json"), JSON.stringify(report, null, 2), "utf8");
for (const r of rows) {
  console.log(
    [r.id, "truth=" + r.truthRegionCount, "found=" + r.detectedRegionCount, "IoU=" + (r.truthBestIoU.join("/") || "-"),
      r.inputMaskMae !== undefined ? "MAE " + r.inputMaskMae + "→" + r.resultMaskMae : "no inpaint",
      r.outsideMaskChangedBytes !== undefined ? "outsideChanged=" + r.outsideMaskChangedBytes : ""].join(" | ")
  );
}
