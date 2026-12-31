var workspace = require("../../services/workspace");
var summaryCore = require("../../core/summary");

function pad2(value) {
  return value < 10 ? "0" + value : "" + value;
}

function formatBytes(bytes) {
  var value = Number(bytes) || 0;
  if (value < 1024) return Math.max(0, Math.round(value)) + " B";
  if (value < 1024 * 1024) return Math.round(value / 1024) + " KB";
  return (value / (1024 * 1024)).toFixed(1) + " MB";
}

function formatDuration(ms) {
  var value = Number(ms) || 0;
  if (value < 1000) return Math.max(1, Math.round(value)) + " 毫秒";
  return (value / 1000).toFixed(1) + " 秒";
}

function formatTime(timestamp, now) {
  var date = new Date(timestamp || now);
  var base = new Date(now || Date.now());
  var time = pad2(date.getHours()) + ":" + pad2(date.getMinutes());
  if (date.getFullYear() === base.getFullYear() && date.getMonth() === base.getMonth() && date.getDate() === base.getDate()) {
    return "今天 " + time;
  }
  return (date.getMonth() + 1) + " 月 " + date.getDate() + " 日 " + time;
}

Page({
  data: {
    items: [],
    count: 0,
    confirmingClear: false
  },

  onShow: function () {
    this.refresh();
  },

  refresh: function () {
    var now = Date.now();
    var items = workspace.getSummaries(now).map(function (raw) {
      var item = summaryCore.sanitizeSummary(raw);
      var mediaLabel = item.mediaType === "video" ? "视频" : "图片";
      return Object.assign({}, item, {
        outcomeText: summaryCore.outcomeText(item),
        classificationText: item.classification === "corrected" ? "人工修正" : "自动修复",
        mediaLabel: mediaLabel,
        specText: mediaLabel + " · " + item.width + " × " + item.height + " · " + formatBytes(item.sizeBytes),
        durationText: formatDuration(item.elapsedMs),
        timeText: formatTime(item.finishedAt, now)
      });
    });
    this.setData({ items: items, count: items.length, confirmingClear: false });
  },

  onRequestClear: function () {
    if (!this.data.count) return;
    this.setData({ confirmingClear: true });
  },

  onCancelClear: function () {
    this.setData({ confirmingClear: false });
  },

  onConfirmClear: function () {
    workspace.clearSummaries();
    this.refresh();
    wx.showToast({ title: "已清空处理记录", icon: "none" });
  },

  onGoHome: function () {
    wx.navigateBack({
      fail: function () { wx.reLaunch({ url: "/pages/index/index" }); }
    });
  }
});
