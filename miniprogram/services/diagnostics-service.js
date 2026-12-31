/**
 * Anonymous diagnostics runtime.
 *
 * This build has no analytics SDK and no configured receiver endpoint. When the
 * switch is on, a bounded local queue is kept for a future approved endpoint.
 * Nothing is sent anywhere; the UI states this explicitly. If an endpoint is
 * added later, send() is the only place allowed to transmit sanitized events,
 * and only while the preference remains enabled.
 */

var diag = require("../core/diagnostics");
var policyModule = require("../core/policy");
var workspace = require("./workspace");

function environmentFields() {
  var env = {};
  try {
    var device = typeof wx.getDeviceInfo === "function" ? wx.getDeviceInfo() : {};
    var base = typeof wx.getAppBaseInfo === "function" ? wx.getAppBaseInfo() : {};
    env.deviceBrand = device.brand || "";
    env.deviceModel = device.model || "";
    env.system = base.system || device.system || "";
    env.platform = base.platform || device.platform || "";
    env.wechatVersion = base.version || "";
    env.sdkVersion = base.SDKVersion || "";
    env.appVersion = policyModule.POLICY.version;
  } catch (error) {}
  return env;
}

function isEnabled() {
  return workspace.getPrefs().diagnosticsEnabled === true;
}

function setEnabled(value) {
  var prefs = workspace.savePrefs({ diagnosticsEnabled: !!value });
  if (!value) workspace.saveDiagnosticQueue([]);
  return prefs;
}

function pruneQueue(queue, now) {
  var cutoff = now - policyModule.POLICY.diagnostics.queueTtlMs;
  var result = [];
  for (var i = 0; i < queue.length; i++) {
    var item = queue[i];
    if (item && item.createdAt > cutoff && item.payload) result.push(item);
  }
  return result.slice(-policyModule.POLICY.diagnostics.maxQueue);
}

/**
 * Record a sanitized event locally only when the user's switch is on.
 * Never includes files, buffers, media dimensions, masks, names or free text.
 */
function track(eventName, fields) {
  if (!isEnabled()) return false;
  var merged = Object.assign({}, environmentFields(), fields || {}, { event: eventName });
  var payload = diag.sanitizeDiagnosticEvent(merged);
  if (!payload) return false;
  var now = Date.now();
  var queue = pruneQueue(workspace.getDiagnosticQueue(), now);
  queue.push({ createdAt: now, payload: payload });
  if (queue.length > policyModule.POLICY.diagnostics.maxQueue) queue = queue.slice(-policyModule.POLICY.diagnostics.maxQueue);
  workspace.saveDiagnosticQueue(queue);
  return true;
}

function getStatus() {
  return {
    enabled: isEnabled(),
    queued: pruneQueue(workspace.getDiagnosticQueue(), Date.now()).length,
    remoteConfigured: !!policyModule.POLICY.diagnostics.endpoint
  };
}

module.exports = {
  environmentFields: environmentFields,
  isEnabled: isEnabled,
  setEnabled: setEnabled,
  track: track,
  getStatus: getStatus
};
