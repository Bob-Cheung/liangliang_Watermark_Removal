var policyModule = require("../../core/policy");
var diagnostics = require("../../services/diagnostics-service");

Page({
  data: {
    diagnosticsEnabled: false,
    hasRemoteDiag: false,
    queued: 0,
    version: policyModule.POLICY.version,
    policyId: policyModule.POLICY.id,
    maxEdgeText: String(policyModule.POLICY.image.maxEdge),
    maxSizeText: Math.round(policyModule.POLICY.image.maxBytes / 1024 / 1024) + "MB",
    videoMaxEdgeText: String(policyModule.POLICY.video.maxEdge),
    videoMaxDurationText: String(policyModule.POLICY.video.maxDurationSec),
    videoMaxSizeText: Math.round(policyModule.POLICY.video.maxBytes / 1024 / 1024) + "MB",
    videoMaxFpsText: String(policyModule.POLICY.video.maxFps),
    validatedOn: policyModule.POLICY.validation.validatedOn
  },

  onShow: function () {
    this.refresh();
  },

  refresh: function () {
    var status = diagnostics.getStatus();
    this.setData({
      diagnosticsEnabled: status.enabled,
      hasRemoteDiag: status.remoteConfigured || !!policyModule.POLICY.diagnostics.endpoint,
      queued: status.queued
    });
  },

  onToggleDiagnostics: function (event) {
    var value = !!(event.detail && event.detail.value);
    diagnostics.setEnabled(value);
    this.refresh();
    wx.showToast({
      title: value ? (this.data.hasRemoteDiag ? "匿名诊断已开启" : "已开启，当前仅保存在本机") : "匿名诊断已关闭",
      icon: "none",
      duration: 2200
    });
  }
});
