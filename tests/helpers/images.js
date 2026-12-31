const fs = require("fs");
const path = require("path");
const { PNG } = require("pngjs");

const BENCHMARK_DIR = path.resolve(__dirname, "../fixtures/benchmark");

function readManifest() {
  return JSON.parse(fs.readFileSync(path.join(BENCHMARK_DIR, "manifest.json"), "utf8"));
}

function readPng(file) {
  const png = PNG.sync.read(fs.readFileSync(file));
  return { png, width: png.width, height: png.height, rgba: png.data };
}

/** Bilinear resampling for the Node-side replica of canvas drawImage analysis. */
function resizeRGBA(src, sw, sh, dw, dh) {
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const fy = (y + 0.5) * sh / dh - 0.5;
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(fy)));
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = Math.max(0, fy - y0);
    for (let x = 0; x < dw; x++) {
      const fx = (x + 0.5) * sw / dw - 0.5;
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(fx)));
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = Math.max(0, fx - x0);
      for (let k = 0; k < 4; k++) {
        const a = src[(y0 * sw + x0) * 4 + k];
        const b = src[(y0 * sw + x1) * 4 + k];
        const c = src[(y1 * sw + x0) * 4 + k];
        const d = src[(y1 * sw + x1) * 4 + k];
        out[(y * dw + x) * 4 + k] = Math.round(
          a * (1 - wx) * (1 - wy) + b * wx * (1 - wy) + c * (1 - wx) * wy + d * wx * wy
        );
      }
    }
  }
  return out;
}

function analysisPixels(rgba, width, height, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const aw = Math.max(1, Math.round(width * scale));
  const ah = Math.max(1, Math.round(height * scale));
  return { rgba: resizeRGBA(rgba, width, height, aw, ah), width: aw, height: ah };
}

function loadBenchmark() {
  const manifest = readManifest();
  return manifest.samples.map((sample) => {
    const input = readPng(path.join(BENCHMARK_DIR, sample.input));
    const clean = readPng(path.join(BENCHMARK_DIR, sample.clean));
    return Object.assign({}, sample, {
      rgba: input.rgba,
      width: input.width,
      height: input.height,
      cleanRgba: clean.rgba
    });
  });
}

function normalizedTruthBoxes(sample) {
  return sample.boxes.map((b) => ({ x: b.x / sample.width, y: b.y / sample.height, w: b.w / sample.width, h: b.h / sample.height }));
}

function iou(a, b) {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

function meanAbsErrorInMask(rgbaA, rgbaB, mask) {
  let total = 0;
  let pixels = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    total += Math.abs(rgbaA[i * 4] - rgbaB[i * 4]) + Math.abs(rgbaA[i * 4 + 1] - rgbaB[i * 4 + 1]) + Math.abs(rgbaA[i * 4 + 2] - rgbaB[i * 4 + 2]);
    pixels += 3;
  }
  return pixels ? total / pixels : 0;
}

module.exports = {
  BENCHMARK_DIR,
  readManifest,
  readPng,
  resizeRGBA,
  analysisPixels,
  loadBenchmark,
  normalizedTruthBoxes,
  iou,
  meanAbsErrorInMask
};
