/**
 * Local-only persistence and working-file lifecycle.
 * Storage keys are private to this build; there is no account or server ID.
 */

var policyModule = require("../core/policy");
var summaryModule = require("../core/summary");

var KEYS = {
  task: "jingyin.task.v1",
  summaries: "jingyin.summaries.v1",
  prefs: "jingyin.prefs.v1",
  diagQueue: "jingyin.diag.queue.v1"
};

var fs = null;

function fileSystem() {
  if (!fs) fs = wx.getFileSystemManager();
  return fs;
}

function rootDir() {
  return wx.env.USER_DATA_PATH + "/workspace";
}

function taskDir(taskId) {
  return rootDir() + "/" + taskId;
}

function defaultPrefs() {
  return {
    rightsAckVersion: "",
    rightsAckAt: 0,
    diagnosticsEnabled: policyModule.POLICY.diagnostics.defaultEnabled
  };
}

function getPrefs() {
  try {
    var stored = wx.getStorageSync(KEYS.prefs);
    if (stored && typeof stored === "object") return Object.assign(defaultPrefs(), stored);
  } catch (error) {}
  return defaultPrefs();
}

function savePrefs(patch) {
  var next = Object.assign(getPrefs(), patch || {});
  wx.setStorageSync(KEYS.prefs, next);
  return next;
}

function hasRightsAcknowledged(prefs) {
  var value = prefs || getPrefs();
  return value.rightsAckVersion === policyModule.POLICY.rightsAckVersion && Number(value.rightsAckAt) > 0;
}

function acknowledgeRights(now) {
  return savePrefs({
    rightsAckVersion: policyModule.POLICY.rightsAckVersion,
    rightsAckAt: now || Date.now()
  });
}

function getTask() {
  try {
    var task = wx.getStorageSync(KEYS.task);
    return task && typeof task === "object" && task.id ? task : null;
  } catch (error) {
    return null;
  }
}

function saveTask(task) {
  wx.setStorageSync(KEYS.task, task);
}

function clearTask() {
  try { wx.removeStorageSync(KEYS.task); } catch (error) {}
}

function getSummaries(now) {
  var current = now || Date.now();
  var raw;
  try { raw = wx.getStorageSync(KEYS.summaries); } catch (error) { raw = []; }
  var list = summaryModule.pruneSummaries(Array.isArray(raw) ? raw : [], current);
  try { wx.setStorageSync(KEYS.summaries, list); } catch (error) {}
  return list;
}

function addSummary(summary) {
  var list = getSummaries(Date.now());
  list.unshift(summaryModule.sanitizeSummary(summary));
  list = list.slice(0, 120);
  wx.setStorageSync(KEYS.summaries, list);
  return list;
}

function clearSummaries() {
  try { wx.removeStorageSync(KEYS.summaries); } catch (error) {}
}

function exists(path) {
  try {
    fileSystem().accessSync(path);
    return true;
  } catch (error) {
    return false;
  }
}

function ensureRoot() {
  var root = rootDir();
  if (!exists(root)) {
    try { fileSystem().mkdirSync(root, true); } catch (error) {}
  }
  return root;
}

function makeId() {
  return "t" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function createTaskDir(taskId) {
  ensureRoot();
  var dir = taskDir(taskId);
  try {
    if (!exists(dir)) fileSystem().mkdirSync(dir, true);
  } catch (error) {
    var coded = new Error("workspace mkdir failed");
    coded.code = "STORAGE_FAILED";
    throw coded;
  }
  return dir;
}

function extensionFor(format) {
  var normalized = policyModule.normalizeFormat(format);
  if (normalized === "jpeg") return "jpg";
  if (normalized === "png" || normalized === "webp" || normalized === "mp4") return normalized;
  return "img";
}

function copySourceIn(srcPath, taskId, format) {
  createTaskDir(taskId);
  var dest = taskDir(taskId) + "/source." + extensionFor(format);
  try {
    fileSystem().copyFileSync(srcPath, dest);
  } catch (error) {
    var coded = new Error("copy source failed");
    coded.code = "STORAGE_FAILED";
    throw coded;
  }
  return dest;
}

function removeDirRecursive(dir) {
  var manager = fileSystem();
  if (!exists(dir)) return true;
  try {
    manager.rmdirSync(dir, true);
    if (!exists(dir)) return true;
  } catch (error) {
    // Fall through to manual removal, which also handles older base libraries.
  }
  try {
    var names = manager.readdirSync(dir);
    for (var i = 0; i < names.length; i++) {
      var child = dir + "/" + names[i];
      var stat = manager.statSync(child);
      if (stat && stat.isDirectory && stat.isDirectory()) removeDirRecursive(child);
      else manager.unlinkSync(child);
    }
    manager.rmdirSync(dir, false);
  } catch (error) {}
  return !exists(dir);
}

function removeTaskDir(taskId) {
  return removeDirRecursive(taskDir(taskId));
}

/**
 * Remove work directories that are not referenced by the one active task.
 * Summary records contain no files, so orphan directories are always safe to
 * discard on launch.
 */
function sweepOrphanWorkDirs(activeTaskId) {
  var manager = fileSystem();
  if (!exists(rootDir())) return 0;
  var names;
  try { names = manager.readdirSync(rootDir()); } catch (error) { return 0; }
  var removed = 0;
  for (var i = 0; i < names.length; i++) {
    if (names[i] === activeTaskId) continue;
    var path = rootDir() + "/" + names[i];
    try {
      var stat = manager.statSync(path);
      if (stat && stat.isDirectory && stat.isDirectory()) {
        if (removeDirRecursive(path)) removed++;
      }
    } catch (error) {}
  }
  return removed;
}

function getDiagnosticQueue() {
  try {
    var q = wx.getStorageSync(KEYS.diagQueue);
    return Array.isArray(q) ? q : [];
  } catch (error) {
    return [];
  }
}

function saveDiagnosticQueue(queue) {
  try { wx.setStorageSync(KEYS.diagQueue, queue); } catch (error) {}
}

module.exports = {
  KEYS: KEYS,
  rootDir: rootDir,
  taskDir: taskDir,
  getPrefs: getPrefs,
  savePrefs: savePrefs,
  hasRightsAcknowledged: hasRightsAcknowledged,
  acknowledgeRights: acknowledgeRights,
  getTask: getTask,
  saveTask: saveTask,
  clearTask: clearTask,
  getSummaries: getSummaries,
  addSummary: addSummary,
  clearSummaries: clearSummaries,
  exists: exists,
  makeId: makeId,
  createTaskDir: createTaskDir,
  copySourceIn: copySourceIn,
  removeTaskDir: removeTaskDir,
  sweepOrphanWorkDirs: sweepOrphanWorkDirs,
  getDiagnosticQueue: getDiagnosticQueue,
  saveDiagnosticQueue: saveDiagnosticQueue
};
