/* Static delivery checks for the mini program package. */
const fs = require("fs");
const path = require("path");
const root = path.resolve(__dirname, "..");
const miniRoot = path.join(root, "miniprogram");
const failures = [];
const notes = [];

function exists(rel) {
  return fs.existsSync(path.join(root, rel));
}
function fail(message) { failures.push(message); }

for (const rel of [
  "project.config.json",
  "miniprogram/app.js",
  "miniprogram/app.json",
  "miniprogram/pages/index/index.js",
  "miniprogram/pages/index/index.wxml",
  "miniprogram/pages/index/index.wxss",
  "miniprogram/pages/records/index.js",
  "miniprogram/pages/settings/index.js",
  "miniprogram/core/detector.js",
  "miniprogram/core/inpaint.js",
  "miniprogram/core/policy.js",
  "miniprogram/services/image-processor.js",
  "miniprogram/services/workspace.js"
]) {
  if (!exists(rel)) fail("missing " + rel);
}

const app = JSON.parse(fs.readFileSync(path.join(root, "project.config.json"), "utf8"));
if (app.miniprogramRoot !== "miniprogram/") fail("project.config.json must point miniprogramRoot at miniprogram/");
const appJson = JSON.parse(fs.readFileSync(path.join(miniRoot, "app.json"), "utf8"));
for (const page of appJson.pages) {
  for (const ext of [".js", ".json", ".wxml", ".wxss"]) {
    if (!fs.existsSync(path.join(miniRoot, page + ext))) fail("missing page file " + page + ext);
  }
}

const codeFiles = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(js|wxml|json)$/.test(entry.name)) codeFiles.push(full);
  }
}
walk(miniRoot);
const forbidden = [
  /\bwx\.request\s*\(/,
  /\bwx\.uploadFile\s*\(/,
  /\bwx\.downloadFile\s*\(/,
  /\bwx\.connectSocket\s*\(/,
  /\bwx\.cloud\b/,
  /<web-view\b/,
  /<script\b[^>]*\bsrc=/i
];
for (const file of codeFiles) {
  const text = fs.readFileSync(file, "utf8");
  for (const pattern of forbidden) {
    if (pattern.test(text)) fail("forbidden network/embedding API in " + path.relative(root, file) + ": " + pattern);
  }
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const deps = Object.assign({}, pkg.dependencies || {}, pkg.devDependencies || {});
for (const name of Object.keys(deps)) {
  if (/analytics|sentry|umeng|tencent|sensorsdata/i.test(name)) fail("suspicious dependency " + name);
}

let bytes = 0;
function sizeOf(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sizeOf(full);
    else bytes += fs.statSync(full).size;
  }
}
sizeOf(miniRoot);
notes.push("miniprogram source+asset bytes: " + bytes);
if (bytes > 2 * 1024 * 1024) fail("source+asset payload exceeds 2MB: " + bytes);

console.log(JSON.stringify({ ok: failures.length === 0, failures, notes, sourceFiles: codeFiles.length }, null, 2));
process.exit(failures.length ? 1 : 0);
