var policyModule = require("../../core/policy");
var errors = require("../../core/errors");
var maskCore = require("../../core/mask");
var timelineCore = require("../../core/video-timeline");
var detector = require("../../core/detector");
var inpaint = require("../../core/inpaint");
var machine = require("../../core/task-machine");
var summaryCore = require("../../core/summary");
var workspace = require("../../services/workspace");
var processor = require("../../services/image-processor");
var videoProcessor = require("../../services/video-processor");
var diagnostics = require("../../services/diagnostics-service");

var POLICY = policyModule.POLICY;

var DEMOS = [
  {
    key: "ridge",
    name: "晨雾山谷",
    sub: "山野手记",
    src: "/assets/demo/ridge.jpg",
    width: 1280,
    height: 853,
    sizeBytes: 103507,
    format: "jpeg"
  },
  {
    key: "coast",
    name: "潮汐手帖",
    sub: "海岸与波光",
    src: "/assets/demo/coast.jpg",
    width: 1024,
    height: 1280,
    sizeBytes: 113244,
    format: "jpeg"
  }
];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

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

function formatSeconds(value) {
  var number = Number(value);
  if (!Number.isFinite(number)) return "0";
  var rounded = Math.round(number * 10) / 10;
  return Math.abs(rounded - Math.round(rounded)) < 0.0001 ? String(Math.round(rounded)) : rounded.toFixed(1);
}

function formatRelativeTime(timestamp, now) {
  var date = new Date(timestamp || now);
  var base = new Date(now || Date.now());
  var time = pad2(date.getHours()) + ":" + pad2(date.getMinutes());
  if (date.getFullYear() === base.getFullYear() && date.getMonth() === base.getMonth() && date.getDate() === base.getDate()) {
    return "今天 " + time;
  }
  return (date.getMonth() + 1) + " 月 " + date.getDate() + " 日 " + time;
}

function decorateSummary(raw, now) {
  var item = summaryCore.sanitizeSummary(raw);
  var mediaLabel = item.mediaType === "video" ? "视频" : "图片";
  return Object.assign({}, item, {
    outcomeText: summaryCore.outcomeText(item),
    glyph: item.mediaType === "video" ? "视" : "图",
    specText: mediaLabel + " · " + item.width + " × " + item.height + " · " + formatBytes(item.sizeBytes),
    timeText: formatRelativeTime(item.finishedAt, now),
    durationText: formatDuration(item.elapsedMs)
  });
}

function emptyWorkFields() {
  return {
    sourceUrl: "",
    photoW: 0,
    photoH: 0,
    boxes: [],
    regionCount: 0,
    autoCount: 0,
    manualCount: 0,
    canConfirm: false,
    canUndoMask: false,
    maskStatus: "",
    hintText: "",
    editMode: "none",
    draftStyle: "",
    progress: 0,
    stageTitle: "",
    stageDetail: "",
    cancelling: false,
    resultUrl: "",
    resultW: 0,
    resultH: 0,
    compareOriginal: false,
    saving: false,
    saveError: "",
    saveErrorCode: "",
    errorCode: "",
    errorMessage: "",
    errorStage: "",
    failedTitle: "",
    retryLabel: "",
    canAdjust: false,
    isVideo: false,
    originalUrl: "",
    resultCopy: "",
    videoTimeChips: [],
    reviewTimeSec: 0,
    reviewTimeLabel: "",
    regionRanges: []
  };
}

Page({
  data: Object.assign({
    view: "home",
    rightsAck: false,
    diagnosticsEnabled: false,
    hasRemoteDiag: false,
    videoSupported: false,
    videoEntryTag: "需真机",
    videoSupportText: "",
    summaries: [],
    recentSummaries: [],
    summaryCount: 0,
    homeNotice: "",
    demos: DEMOS.map(function (item) {
      return { key: item.key, name: item.name, sub: item.sub, src: item.src };
    }),
    policyVersion: POLICY.version,
    maxEdgeText: String(POLICY.image.maxEdge),
    maxSizeText: Math.round(POLICY.image.maxBytes / 1024 / 1024) + "MB",
    maxVideoEdgeText: String(POLICY.video.maxEdge),
    maxVideoDurationText: String(POLICY.video.maxDurationSec),
    maxVideoSizeText: Math.round(POLICY.video.maxBytes / 1024 / 1024) + "MB"
  }, emptyWorkFields()),

  onLoad: function () {
    var info = typeof wx.getWindowInfo === "function" ? wx.getWindowInfo() : wx.getSystemInfoSync();
    this._windowWidth = info.windowWidth || 375;
    this._windowHeight = info.windowHeight || 667;
    this._active = null;
    this._op = null;
    this._starting = false;
    this._saving = false;
    this._strokeCache = null;
    this._reviewTimeSec = null;
    this._bootstrapped = false;
    this._dragStart = null;
    this._lastDragPoint = null;
    this._removeStart = null;
    this._lastRemovePoint = null;
    this._scrollMeasureTimer = null;
    this._stageRect = null;
    this._videoSupport = videoProcessor.getVideoCapability();
    this.syncPrefs();
    this.bootstrap();
  },

  onShow: function () {
    if (!this._bootstrapped) return;
    this.syncPrefs();
    this.refreshSummaries();
    if (this._active) {
      if (this._active.state === "interrupted" && this.data.view !== "interrupted") {
        this.renderTask(this._active);
      }
    } else if (this.data.view !== "saved" && this.data.view !== "home") {
      this.setData(Object.assign(emptyWorkFields(), { view: "home" }));
    }
  },

  onHide: function () {
    var task = this._active;
    if (!task || (task.state !== "detecting" && task.state !== "processing")) return;
    if (this._op) {
      this._op.cancelled = true;
      this._op.reason = "hide";
    }
    var moved = machine.transition(task.state, "interrupt");
    if (!moved.ok) return;
    task.state = moved.state;
    task.errorStage = moved.errorStage;
    task.errorCode = "INTERRUPTED";
    task.updatedAt = Date.now();
    try { workspace.saveTask(task); } catch (error) {}
    this._active = task;
  },

  syncPrefs: function () {
    var prefs = workspace.getPrefs();
    var videoCap = this._videoSupport || videoProcessor.getVideoCapability();
    this._videoSupport = videoCap;
    var videoNote = "";
    var entryTag = "暂不可用";
    if (videoCap.supported) {
      videoNote = "视频：MP4 / H.264 · " + POLICY.video.minDurationSec + "–" + POLICY.video.maxDurationSec + " 秒 · 长边 ≤ " + POLICY.video.maxEdge + "px · 保留原声";
      entryTag = "保留原声";
    } else if (videoCap.reason === "DEVTOOLS") {
      videoNote = "视频去水印已接入；开发者工具不支持逐帧编码，请用真机微信体验。";
      entryTag = "需真机";
    } else {
      videoNote = videoCap.message || errors.messageFor("VIDEO_DEVICE_UNSUPPORTED");
    }
    this.setData({
      rightsAck: workspace.hasRightsAcknowledged(prefs),
      diagnosticsEnabled: prefs.diagnosticsEnabled === true,
      hasRemoteDiag: !!POLICY.diagnostics.endpoint,
      videoSupported: videoCap.supported === true,
      videoEntryTag: entryTag,
      videoSupportText: videoNote
    });
  },

  refreshSummaries: function () {
    var now = Date.now();
    var decorated = workspace.getSummaries(now).map(function (item) { return decorateSummary(item, now); });
    this._summaries = decorated;
    this.setData({
      summaries: decorated,
      recentSummaries: decorated.slice(0, 3),
      summaryCount: decorated.length
    });
  },

  safeTrack: function (eventName, fields) {
    try { diagnostics.track(eventName, fields); } catch (error) {}
  },

  onAcknowledge: function () {
    if (this.data.rightsAck) {
      workspace.savePrefs({ rightsAckVersion: "", rightsAckAt: 0 });
      this.syncPrefs();
      return;
    }
    workspace.acknowledgeRights(Date.now());
    this.syncPrefs();
  },

  showAckToast: function () {
    wx.showToast({ title: "请先确认素材授权", icon: "none", duration: 2200 });
  },

  bootstrap: async function () {
    var now = Date.now();
    var task = workspace.getTask();
    var taskWasExpired = false;
    var validStates = ["detecting", "review", "processing", "ready", "failed", "interrupted"];
    if (task) {
      var sourceOk = !!(task.media && task.media.sourcePath && workspace.exists(task.media.sourcePath));
      var needsVideoPoster = !!(task.media && task.media.type === "video" && (task.state === "review" || task.state === "processing" || ((task.state === "failed" || task.state === "interrupted") && task.errorStage === "repair")));
      var posterOk = !needsVideoPoster || !!(task.media.posterPath && workspace.exists(task.media.posterPath));
      if (!task.media || now >= Number(task.expiresAt) || !sourceOk || !posterOk || validStates.indexOf(task.state) === -1) {
        taskWasExpired = now >= Number(task.expiresAt);
        if (!sourceOk) task.errorCode = task.errorCode || "STORAGE_FAILED";
        try { workspace.removeTaskDir(task.id); } catch (error) {}
        try {
          workspace.addSummary(summaryCore.buildSummary(task, taskWasExpired ? "expired" : "abandoned", now, POLICY));
        } catch (error) {}
        try { workspace.clearTask(); } catch (error) {}
        task = null;
      } else if (task.state === "detecting" || task.state === "processing") {
        var interrupted = machine.transition(task.state, "interrupt");
        task.state = interrupted.state;
        task.errorStage = interrupted.errorStage;
        task.errorCode = "INTERRUPTED";
        task.updatedAt = now;
        workspace.saveTask(task);
      } else if (task.state === "ready") {
        if (!task.output || !task.output.path || !workspace.exists(task.output.path)) {
          task.state = "interrupted";
          task.errorStage = "repair";
          task.errorCode = "INTERRUPTED";
          task.output = null;
          task.updatedAt = now;
          workspace.saveTask(task);
        }
      } else if (task.state === "review") {
        var version = maskCore.findVersion(task.masks || [], task.currentMaskId);
        if (!version) {
          task.state = "interrupted";
          task.errorStage = "repair";
          task.errorCode = "STORAGE_FAILED";
          task.updatedAt = now;
          workspace.saveTask(task);
        }
      } else if (task.state === "interrupted" && !task.errorCode) {
        task.errorCode = "INTERRUPTED";
        workspace.saveTask(task);
      }
    }
    this._active = task || null;
    try { workspace.sweepOrphanWorkDirs(this._active ? this._active.id : null); } catch (error) {}
    this._bootstrapped = true;
    this.syncPrefs();
    this.refreshSummaries();
    if (this._active) {
      this.renderTask(this._active);
    } else {
      var fields = Object.assign(emptyWorkFields(), { view: "home" });
      fields.homeNotice = taskWasExpired ? "上一份工作文件已超过 24 小时，已自动清理。" : "";
      this.setData(fields);
    }
  },

  layoutPhoto: function (width, height) {
    var maxWidth = Math.min(this._windowWidth - 36, 560);
    var maxHeight = Math.min(this._windowHeight * 0.55, 620);
    var ratio = Math.min(maxWidth / width, maxHeight / height);
    return { width: Math.round(width * ratio), height: Math.round(height * ratio) };
  },

  renderTask: function (task) {
    var fields = emptyWorkFields();
    var layout = this.layoutPhoto(task.media.width, task.media.height);
    var isVideo = task.media.type === "video";
    fields.isVideo = isVideo;
    fields.sourceUrl = isVideo ? (task.media.posterPath || "") : task.media.sourcePath;
    fields.originalUrl = task.media.sourcePath;
    fields.photoW = layout.width;
    fields.photoH = layout.height;
    fields.resultW = layout.width;
    fields.resultH = layout.height;
    if (task.state === "detecting") {
      fields.view = "detecting";
      fields.stageTitle = isVideo ? "正在抽取参考画面" : "正在分析画面";
      fields.stageDetail = isVideo
        ? "只在本机按时间抽取参考画面，查找固定位置、可能分时段出现的水印；原视频不会上传。"
        : "只在本机查找固定位置的文字或标识，素材不会上传。";
      fields.progress = isVideo ? 4 : 8;
    } else if (task.state === "review") {
      var version = maskCore.findVersion(task.masks || [], task.currentMaskId);
      var regions = version && version.regions ? version.regions : [];
      var durationSec = isVideo ? Number(task.media.durationSec) || 0 : 0;
      var currentTime = isVideo ? Number(this._reviewTimeSec) : 0;
      var previewFrames = isVideo && Array.isArray(task.media.previewFrames) ? task.media.previewFrames : [];
      var currentFrame = null;
      if (isVideo) {
        if (!Number.isFinite(currentTime)) currentTime = 0;
        currentFrame = previewFrames.filter(function (frame) { return Math.abs(Number(frame.timeSec) - currentTime) < 0.001; })[0] || null;
        if (!currentFrame && previewFrames.length) {
          currentFrame = previewFrames.filter(function (frame) {
            return regions.some(function (region) { return timelineCore.isRegionActiveAt(region, frame.timeSec, durationSec); });
          })[0] || previewFrames[0];
          currentTime = Number(currentFrame.timeSec) || 0;
        }
        this._reviewTimeSec = currentTime;
        fields.reviewTimeSec = currentTime;
        fields.reviewTimeLabel = "参考画面 " + formatSeconds(currentTime) + " / " + formatSeconds(durationSec) + " 秒";
        if (currentFrame && currentFrame.path) fields.sourceUrl = currentFrame.path;
        fields.videoTimeChips = previewFrames.map(function (frame) {
          var sec = Number(frame.timeSec) || 0;
          return {
            timeSec: sec,
            label: formatSeconds(sec) + "s",
            selected: Math.abs(sec - currentTime) < 0.001,
            active: regions.some(function (region) { return timelineCore.isRegionActiveAt(region, sec, durationSec); })
          };
        });
      }
      var visibleRegions = isVideo
        ? regions.filter(function (region) { return timelineCore.isRegionActiveAt(region, currentTime, durationSec); })
        : regions;
      fields.view = "review";
      fields.boxes = visibleRegions.map(function (region, index) {
        return {
          id: region.id,
          index: index + 1,
          source: region.source,
          isUser: region.source === "user",
          style: "left:" + (region.x * 100).toFixed(3) + "%;top:" + (region.y * 100).toFixed(3) + "%;width:" + (region.w * 100).toFixed(3) + "%;height:" + (region.h * 100).toFixed(3) + "%;"
        };
      });
      fields.regionCount = regions.length;
      fields.autoCount = regions.filter(function (r) { return r.source === "auto"; }).length;
      fields.manualCount = regions.filter(function (r) { return r.source === "user"; }).length;
      fields.regionRanges = isVideo ? regions.map(function (region, index) {
        var range = timelineCore.regionRange(region, durationSec);
        return {
          id: region.id,
          label: (region.source === "user" ? "补画" : "自动") + " " + (index + 1),
          sourceLabel: region.source === "user" ? "人工" : "自动",
          startText: formatSeconds(range.startSec),
          endText: formatSeconds(range.endSec),
          active: timelineCore.isRegionActiveAt(region, currentTime, durationSec)
        };
      }) : [];
      fields.canConfirm = regions.length > 0;
      fields.canUndoMask = !!(version && version.parentId);
      fields.maskStatus = version && version.manual ? "已人工调整" : "自动识别";
      fields.hintText = regions.length
        ? (isVideo
          ? "绿色是当前参考时间点生效的区域。每条区域只在自己设定的起止秒内修复；先切换时间查看，再调整下方起止秒。"
          : "浅绿色的是将要修复的区域。确认之前，不会改动任何像素。")
        : (isVideo
          ? "当前没有可确认的修复区域。可以切换参考画面后补画一块区域，或换一段视频。"
          : "没有找到明确的水印。你可以补画一块区域再试，或换一张图片。");
    } else if (task.state === "processing") {
      fields.view = "processing";
      fields.stageTitle = isVideo ? "准备逐帧修复" : "准备修复区域";
      fields.stageDetail = isVideo
        ? "按每条区域的起止秒逐帧处理；中间没有生效区域的时间段保持原画面。请保持在小程序内。"
        : "只处理已确认的区域；请保持在小程序内。";
      fields.progress = isVideo ? 2 : 4;
    } else if (task.state === "ready") {
      fields.view = "ready";
      fields.resultUrl = task.output.path;
      fields.maskStatus = task.classification === "corrected" ? "人工修正后修复" : "自动识别修复";
      fields.resultCopy = isVideo
        ? "保持原分辨率并保留原声。可以切换原片对照，再决定是否保存。"
        : "保持原分辨率。可以切换原图对照，再决定是否保存。";
    } else if (task.state === "failed" || task.state === "interrupted") {
      var isInterrupted = task.state === "interrupted";
      fields.view = task.state;
      fields.errorCode = task.errorCode || (isInterrupted ? "INTERRUPTED" : "UNKNOWN_ERROR");
      fields.errorStage = task.errorStage || "repair";
      fields.errorMessage = errors.messageFor(fields.errorCode);
      fields.failedTitle = isInterrupted ? "处理被中断了" : (fields.errorStage === "detection" ? "自动识别没有完成" : "这次修复没有完成");
      fields.retryLabel = fields.errorStage === "detection" ? "重新识别" : "重试修复";
      fields.canAdjust = fields.errorStage === "repair";
    } else {
      fields.view = "home";
    }
    fields.editMode = "none";
    fields.draftStyle = "";
    fields.saving = false;
    fields.saveError = "";
    fields.saveErrorCode = "";
    fields.cancelling = false;
    fields.compareOriginal = false;
    this.setData(fields);
    if (task.state === "review") {
      var self = this;
      setTimeout(function () { self.measureStage(); }, 60);
    }
  },

  measureStage: function () {
    var self = this;
    return new Promise(function (resolve) {
      try {
        var query = wx.createSelectorQuery();
        query.select("#photoStage").boundingClientRect(function (rect) {
          if (rect) {
            self._stageRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
          }
          resolve(rect || null);
        }).exec();
      } catch (error) {
        resolve(null);
      }
    });
  },

  onChooseImage: function () {
    if (!this.data.rightsAck) { this.showAckToast(); return; }
    if (this._starting || this._active) return;
    var self = this;
    self._starting = true;
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType: ["album", "camera"],
      sizeType: ["original"],
      success: function (res) {
        var file = res.tempFiles && res.tempFiles[0];
        self._starting = false;
        if (!file) return;
        self.startWorkflow(file.tempFilePath, { sizeBytes: file.size, origin: "album" });
      },
      fail: function (error) {
        self._starting = false;
        var text = (error && error.errMsg) || "";
        if (text.indexOf("cancel") === -1) {
          wx.showToast({ title: "没有成功选择图片，请重试", icon: "none" });
        }
      }
    });
  },

  onChooseVideo: function () {
    if (!this.data.rightsAck) { this.showAckToast(); return; }
    if (this._starting || this._active) return;
    var cap = this._videoSupport || videoProcessor.getVideoCapability();
    if (!cap.supported) {
      wx.showToast({ title: cap.message || errors.messageFor("VIDEO_DEVICE_UNSUPPORTED"), icon: "none", duration: 2800 });
      return;
    }
    var self = this;
    self._starting = true;
    wx.chooseMedia({
      count: 1,
      mediaType: ["video"],
      sourceType: ["album"],
      maxDuration: POLICY.video.maxDurationSec,
      success: function (res) {
        var file = res.tempFiles && res.tempFiles[0];
        self._starting = false;
        if (!file) return;
        self.startVideoWorkflow(file);
      },
      fail: function (error) {
        self._starting = false;
        var text = (error && error.errMsg) || "";
        if (text.indexOf("cancel") === -1) {
          wx.showToast({ title: "没有成功选择视频，请重试", icon: "none" });
        }
      }
    });
  },

  onUseDemo: function (event) {
    if (!this.data.rightsAck) { this.showAckToast(); return; }
    if (this._starting || this._active) return;
    var key = event.currentTarget.dataset.key;
    var demo = DEMOS.filter(function (item) { return item.key === key; })[0];
    if (!demo) return;
    this.startWorkflow(demo.src, { sizeBytes: demo.sizeBytes, origin: "demo" });
  },

  startWorkflow: async function (srcPath, hint) {
    if (this._active || this._starting) return;
    this._starting = true;
    this.setData({ homeNotice: "" });
    var pendingTaskId = "";
    try {
      var info = await processor.inspectImage(srcPath);
      var sizeBytes = hint && hint.sizeBytes ? hint.sizeBytes : processor.getFileSize(srcPath);
      if (!sizeBytes) sizeBytes = processor.getFileSize(info.path || srcPath);
      var validation = policyModule.validateImage({
        width: info.width,
        height: info.height,
        sizeBytes: sizeBytes,
        format: info.format
      });
      if (!validation.ok) {
        this._starting = false;
        this.setData({ homeNotice: errors.messageFor(validation.errorCode) });
        return;
      }
      var now = Date.now();
      var taskId = workspace.makeId();
      pendingTaskId = taskId;
      var destPath = workspace.copySourceIn(info.path || srcPath, taskId, info.format);
      sizeBytes = processor.getFileSize(destPath) || sizeBytes;
      var task = {
        id: taskId,
        createdAt: now,
        updatedAt: now,
        expiresAt: now + POLICY.limits.workTtlMs,
        state: "detecting",
        policyId: POLICY.id,
        policyVersion: POLICY.version,
        rightsAckVersion: POLICY.rightsAckVersion,
        media: {
          type: "image",
          width: info.width,
          height: info.height,
          sizeBytes: sizeBytes,
          format: info.format,
          sourcePath: destPath,
          origin: (hint && hint.origin) || "album"
        },
        masks: [],
        currentMaskId: "",
        classification: "auto",
        errorCode: "",
        errorStage: "",
        elapsedMs: 0,
        timings: { detectMs: 0, repairMs: 0 },
        output: null
      };
      this._strokeCache = null;
      this._active = task;
      workspace.saveTask(task);
      this._starting = false;
      this._op = null;
      this.renderTask(task);
      this.runDetection(task);
    } catch (error) {
      this._starting = false;
      if (pendingTaskId) {
        try { workspace.removeTaskDir(pendingTaskId); } catch (cleanupError) {}
      }
      var code = (error && error.code) || "STORAGE_FAILED";
      this.setData({ homeNotice: errors.messageFor(code) });
    }
  },

  startVideoWorkflow: async function (file) {
    if (this._active || this._starting) return;
    this._starting = true;
    this.setData({ homeNotice: "" });
    var pendingTaskId = "";
    try {
      var srcPath = file.tempFilePath;
      var info = await videoProcessor.inspectVideo(srcPath, {
        sizeBytes: file.size,
        width: file.width,
        height: file.height,
        durationSec: file.duration
      });
      var validation = policyModule.validateVideo(info, POLICY);
      if (!validation.ok) {
        this._starting = false;
        this.setData({ homeNotice: errors.messageFor(validation.errorCode) });
        return;
      }
      var now = Date.now();
      var taskId = workspace.makeId();
      pendingTaskId = taskId;
      var destPath = workspace.copySourceIn(info.path || srcPath, taskId, "mp4");
      var sizeBytes = processor.getFileSize(destPath) || info.sizeBytes;
      if (sizeBytes > POLICY.video.maxBytes) {
        try { workspace.removeTaskDir(taskId); } catch (cleanupError) {}
        this._starting = false;
        this.setData({ homeNotice: errors.messageFor("VIDEO_TOO_LARGE") });
        return;
      }
      var task = {
        id: taskId,
        createdAt: now,
        updatedAt: now,
        expiresAt: now + POLICY.limits.workTtlMs,
        state: "detecting",
        policyId: POLICY.id,
        policyVersion: POLICY.version,
        rightsAckVersion: POLICY.rightsAckVersion,
        media: {
          type: "video",
          width: info.width,
          height: info.height,
          sizeBytes: sizeBytes,
          format: "mp4",
          sourcePath: destPath,
          origin: "album",
          durationSec: info.durationSec,
          fps: info.fps,
          posterPath: ""
        },
        masks: [],
        currentMaskId: "",
        classification: "auto",
        errorCode: "",
        errorStage: "",
        elapsedMs: 0,
        timings: { detectMs: 0, repairMs: 0 },
        output: null
      };
      this._strokeCache = null;
      this._active = task;
      workspace.saveTask(task);
      this._starting = false;
      this._op = null;
      this.renderTask(task);
      this.runVideoDetection(task);
    } catch (error) {
      this._starting = false;
      if (pendingTaskId) {
        try { workspace.removeTaskDir(pendingTaskId); } catch (cleanupError) {}
      }
      var code = (error && error.code) || "VIDEO_DECODE_FAILED";
      this.setData({ homeNotice: errors.messageFor(code) });
    }
  },

  failOperation: function (task, token, error, stage) {
    if (this._op !== token) return;
    if (token.cancelled) {
      if (token.reason === "user") {
        this.safeTrack("cancel", { stage: stage, durationMs: Date.now() - token.startedAt, ok: true });
        this.finishActive("cancelled", "已取消，本机临时文件已清理。");
      }
      return;
    }
    if (!this._active || this._active.id !== task.id) return;
    if (task.state !== "detecting" && task.state !== "processing") return;
    var code = error && error.code ? errors.normalizeErrorCode(error.code) : (stage === "detection" ? "DETECTION_FAILED" : "REPAIR_FAILED");
    if (code === "UNKNOWN_ERROR") code = stage === "detection" ? "DETECTION_FAILED" : "REPAIR_FAILED";
    if (stage === "repair" && code === "DETECTION_FAILED") code = "REPAIR_FAILED";
    var moved = machine.transition(task.state, "fail");
    if (!moved.ok) return;
    var duration = Date.now() - token.startedAt;
    task.state = moved.state;
    task.errorStage = moved.errorStage;
    task.errorCode = code;
    task.elapsedMs = (task.elapsedMs || 0) + duration;
    task.updatedAt = Date.now();
    workspace.saveTask(task);
    this._active = task;
    this.safeTrack(stage === "detection" ? "detect_error" : "repair_error", {
      stage: stage,
      durationMs: duration,
      errorCode: code,
      ok: false
    });
    this.renderTask(task);
  },

  runDetection: async function (task) {
    if (this._op) return;
    var token = { cancelled: false, reason: "", startedAt: Date.now() };
    this._op = token;
    var analysis = null;
    try {
      analysis = await processor.readAnalysisPixels(task.media.sourcePath, task.media.width, task.media.height);
      if (token.cancelled) throw processor.codedError("CANCELLED");
      var result = detector.analyzeRgba(analysis.imageData.data, analysis.width, analysis.height, { includeMask: true });
      if (token.cancelled) throw processor.codedError("CANCELLED");
      var duration = Date.now() - token.startedAt;
      var version = maskCore.createAutoVersion(result.regions, Date.now());
      this._strokeCache = {
        taskId: task.id,
        analysisWidth: analysis.width,
        analysisHeight: analysis.height,
        strokeMask: result.strokeMask
      };
      task.masks = [version];
      task.currentMaskId = version.id;
      task.classification = maskCore.classification(version);
      task.elapsedMs = (task.elapsedMs || 0) + duration;
      task.timings.detectMs = duration;
      task.errorCode = "";
      task.errorStage = "";
      task.detectionStats = { regions: result.regions.length, components: result.stats.components };
      task.updatedAt = Date.now();
      var moved = machine.transition(task.state, "detection_done");
      if (!moved.ok) throw processor.codedError("UNKNOWN_ERROR");
      task.state = moved.state;
      workspace.saveTask(task);
      this._active = task;
      this.safeTrack(result.regions.length ? "detect_ok" : "detect_empty", {
        stage: "detect",
        durationMs: duration,
        ok: true
      });
      this.renderTask(task);
    } catch (error) {
      this.failOperation(task, token, error, "detection");
    } finally {
      if (analysis) processor.releaseCanvas(analysis);
      if (this._op === token) this._op = null;
    }
  },

  runVideoDetection: async function (task) {
    if (this._op) return;
    var token = { cancelled: false, reason: "", startedAt: Date.now() };
    this._op = token;
    var samples = null;
    var results = null;
    try {
      samples = await videoProcessor.decodeSamples(task.media.sourcePath, {
        durationSec: task.media.durationSec,
        fps: task.media.fps,
        targets: timelineCore.sampleTimes(task.media.durationSec, 16),
        shouldCancel: function () { return token.cancelled; }
      });
      if (token.cancelled) throw processor.codedError("CANCELLED");
      if (!samples || !samples.length) throw processor.codedError("VIDEO_DECODE_FAILED");
      results = [];
      var chosenIndex = 0;
      var chosenFound = false;
      for (var i = 0; i < samples.length; i++) {
        var sample = samples[i];
        if (sample.width !== task.media.width || sample.height !== task.media.height) {
          throw processor.codedError("VIDEO_DECODE_FAILED");
        }
        var result = detector.analyzeRgba(sample.data, sample.width, sample.height, { includeMask: true });
        results.push(result);
        if (!chosenFound && result.regions.length) {
          chosenIndex = i;
          chosenFound = true;
        }
      }
      if (token.cancelled) throw processor.codedError("CANCELLED");
      var chosen = samples[chosenIndex];
      var chosenResult = results[chosenIndex];
      var detectedBySample = samples.map(function (item, index) {
        return { timeSec: item.timeSec, regions: results[index].regions };
      });
      var timedRegions = timelineCore.inferTimedRegions(detectedBySample, task.media.durationSec);
      var previewFrames = [];
      for (var p = 0; p < samples.length; p++) {
        if (token.cancelled) throw processor.codedError("CANCELLED");
        var previewPath = workspace.taskDir(task.id) + "/preview-" + p + ".png";
        await videoProcessor.writeFramePng(samples[p], previewPath);
        previewFrames.push({ timeSec: Math.round(samples[p].timeSec * 1000) / 1000, path: previewPath });
      }
      if (token.cancelled) throw processor.codedError("CANCELLED");
      var duration = Date.now() - token.startedAt;
      var version = maskCore.createAutoVersion(timedRegions, Date.now());
      this._strokeCache = {
        taskId: task.id,
        analysisWidth: chosen.width,
        analysisHeight: chosen.height,
        strokeMask: chosenResult.strokeMask
      };
      task.media.previewFrames = previewFrames;
      task.media.posterPath = previewFrames[chosenIndex].path;
      this._reviewTimeSec = previewFrames[chosenIndex].timeSec;
      task.masks = [version];
      task.currentMaskId = version.id;
      task.classification = maskCore.classification(version);
      task.elapsedMs = (task.elapsedMs || 0) + duration;
      task.timings.detectMs = duration;
      task.errorCode = "";
      task.errorStage = "";
      task.detectionStats = { regions: timedRegions.length, components: chosenResult.stats.components, framesSampled: samples.length };
      task.updatedAt = Date.now();
      var moved = machine.transition(task.state, "detection_done");
      if (!moved.ok) throw processor.codedError("UNKNOWN_ERROR");
      task.state = moved.state;
      workspace.saveTask(task);
      this._active = task;
      this.safeTrack(timedRegions.length ? "detect_ok" : "detect_empty", {
        stage: "detect",
        durationMs: duration,
        ok: true
      });
      this.renderTask(task);
    } catch (error) {
      this.failOperation(task, token, error, "detection");
    } finally {
      samples = null;
      results = null;
      if (this._op === token) this._op = null;
    }
  },

  prepareHoleMask: async function (task, token) {
    var version = maskCore.findVersion(task.masks || [], task.currentMaskId);
    if (!maskCore.hasRegions(version)) throw processor.codedError("NO_CONFIRMED_REGION");
    var stroke = this._strokeCache && this._strokeCache.taskId === task.id ? this._strokeCache : null;
    if (!stroke) {
      this.updateProgress(token, 5, "定位修复边缘", "准备本次修复所需的本地数据。");
      var analysis = null;
      try {
        if (task.media.type === "video") {
          if (!task.media.posterPath || !workspace.exists(task.media.posterPath)) throw processor.codedError("STORAGE_FAILED");
          analysis = await processor.readFullPixels(task.media.posterPath, task.media.width, task.media.height);
        } else {
          analysis = await processor.readAnalysisPixels(task.media.sourcePath, task.media.width, task.media.height);
        }
        if (token.cancelled) throw processor.codedError("CANCELLED");
        var result = detector.analyzeRgba(analysis.imageData.data, analysis.width, analysis.height, { includeMask: true });
        stroke = {
          taskId: task.id,
          analysisWidth: analysis.width,
          analysisHeight: analysis.height,
          strokeMask: result.strokeMask
        };
        this._strokeCache = stroke;
      } finally {
        if (analysis) processor.releaseCanvas(analysis);
      }
    }
    if (token.cancelled) throw processor.codedError("CANCELLED");
    var hole = maskCore.buildHoleMask(version, {
      width: task.media.width,
      height: task.media.height,
      analysisWidth: stroke.analysisWidth,
      analysisHeight: stroke.analysisHeight,
      strokeMask: stroke.strokeMask
    });
    if (!hole.count) throw processor.codedError("NO_CONFIRMED_REGION");
    if (hole.count > task.media.width * task.media.height * POLICY.limits.maxRepairAreaRatio) {
      throw processor.codedError("REGION_TOO_LARGE");
    }
    return hole;
  },

  prepareVideoHoleTimeline: async function (task, token) {
    var version = maskCore.findVersion(task.masks || [], task.currentMaskId);
    if (!maskCore.hasRegions(version)) throw processor.codedError("NO_CONFIRMED_REGION");
    var stroke = this._strokeCache && this._strokeCache.taskId === task.id ? this._strokeCache : null;
    if (!stroke) {
      this.updateProgress(token, 3, "定位修复边缘", "准备本次修复所需的本地数据。");
      var analysis = null;
      try {
        if (!task.media.posterPath || !workspace.exists(task.media.posterPath)) throw processor.codedError("STORAGE_FAILED");
        analysis = await processor.readFullPixels(task.media.posterPath, task.media.width, task.media.height);
        if (token.cancelled) throw processor.codedError("CANCELLED");
        var result = detector.analyzeRgba(analysis.imageData.data, analysis.width, analysis.height, { includeMask: true });
        stroke = {
          taskId: task.id,
          analysisWidth: analysis.width,
          analysisHeight: analysis.height,
          strokeMask: result.strokeMask
        };
        this._strokeCache = stroke;
      } finally {
        if (analysis) processor.releaseCanvas(analysis);
      }
    }
    if (token.cancelled) throw processor.codedError("CANCELLED");
    var timeline = maskCore.buildTimedHoleMasks(version, {
      width: task.media.width,
      height: task.media.height,
      analysisWidth: stroke.analysisWidth,
      analysisHeight: stroke.analysisHeight,
      strokeMask: stroke.strokeMask
    }, task.media.durationSec);
    if (!timeline.segments.length) throw processor.codedError("NO_CONFIRMED_REGION");
    var limit = task.media.width * task.media.height * POLICY.limits.maxRepairAreaRatio;
    for (var i = 0; i < timeline.segments.length; i++) {
      if (timeline.segments[i].count > limit) throw processor.codedError("REGION_TOO_LARGE");
    }
    return timeline.segments;
  },

  updateProgress: function (token, percent, title, detail) {
    if (!this._op || this._op !== token || token.cancelled) return;
    if (!this._active || this._active.state !== "processing") return;
    var rounded = Math.max(0, Math.min(100, Math.round(percent)));
    this.setData({ progress: rounded, stageTitle: title, stageDetail: detail || "" });
  },

  runRepair: async function (task) {
    if (this._op) return;
    var token = { cancelled: false, reason: "", startedAt: Date.now() };
    this._op = token;
    var full = null;
    var outPath = "";
    try {
      this.updateProgress(token, 5, "准备修复区域", "只处理已确认的水印范围。");
      var hole = await this.prepareHoleMask(task, token);
      if (token.cancelled) throw processor.codedError("CANCELLED");
      this.updateProgress(token, 10, "读取原图像素", "素材只在你的手机里被读取和处理。");
      full = await processor.readFullPixels(task.media.sourcePath, task.media.width, task.media.height);
      if (token.cancelled) throw processor.codedError("CANCELLED");
      var width = task.media.width;
      var height = task.media.height;
      var iterator = inpaint.inpaintImage(full.imageData.data, width, height, [], {
        holeMask: hole.mask,
        relaxIterations: POLICY.inpainter.relaxIterations
      });
      var next = iterator.next();
      while (!next.done) {
        if (token.cancelled) throw processor.codedError("CANCELLED");
        var value = next.value || {};
        var pct = 12 + (Number(value.progress) || 0) * 80;
        if (value.stage === "prepare") {
          this.updateProgress(token, pct, "划分修复区域", "把你确认的范围和周围画面分开。");
        } else if (value.stage === "seed") {
          this.updateProgress(token, pct, "采样周围颜色", "从紧邻的原始像素开始，向内填充。");
        } else if (value.stage === "relax") {
          this.updateProgress(token, pct, "让画面自然衔接", "正在融合纹理与明暗，让修复边缘更自然。");
        } else {
          this.updateProgress(token, 94, "收尾中", "正在整理修复后的画面。");
        }
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
        next = iterator.next();
      }
      if (token.cancelled) throw processor.codedError("CANCELLED");
      this.updateProgress(token, 95, "生成无损成片", "保持原图分辨率，并导出为 PNG。");
      processor.putPixels(full.canvas, full.imageData);
      outPath = workspace.taskDir(task.id) + "/result.png";
      await processor.exportCanvasToPng(full.canvas, width, height, outPath);
      processor.releaseCanvas(full);
      full = null;
      if (token.cancelled) throw processor.codedError("CANCELLED");
      var checked = await processor.inspectImage(outPath);
      if (checked.width !== width || checked.height !== height) {
        throw processor.codedError("EXPORT_INVALID");
      }
      if (token.cancelled) throw processor.codedError("CANCELLED");
      var duration = Date.now() - token.startedAt;
      task.output = {
        path: outPath,
        format: "png",
        width: checked.width,
        height: checked.height,
        bytes: processor.getFileSize(outPath),
        validated: true,
        createdAt: Date.now()
      };
      task.classification = maskCore.classification(maskCore.findVersion(task.masks, task.currentMaskId));
      task.elapsedMs = (task.elapsedMs || 0) + duration;
      task.timings.repairMs = duration;
      task.errorCode = "";
      task.errorStage = "";
      task.updatedAt = Date.now();
      var moved = machine.transition(task.state, "repair_done");
      if (!moved.ok) throw processor.codedError("UNKNOWN_ERROR");
      task.state = moved.state;
      workspace.saveTask(task);
      this._active = task;
      this.safeTrack("repair_ok", { stage: "repair", durationMs: duration, ok: true });
      this.renderTask(task);
    } catch (error) {
      if (outPath) {
        try { if (workspace.exists(outPath)) wx.getFileSystemManager().unlinkSync(outPath); } catch (cleanupError) {}
      }
      this.failOperation(task, token, error, "repair");
    } finally {
      if (full) processor.releaseCanvas(full);
      if (this._op === token) this._op = null;
    }
  },

  runVideoRepair: async function (task) {
    if (this._op) return;
    var token = { cancelled: false, reason: "", startedAt: Date.now() };
    this._op = token;
    var outPath = "";
    try {
      this.updateProgress(token, 2, "准备逐帧修复", "只处理确认过的固定位置，所有帧都在本机处理。");
      var maskTimeline = await this.prepareVideoHoleTimeline(task, token);
      if (token.cancelled) throw processor.codedError("CANCELLED");
      outPath = workspace.taskDir(task.id) + "/result.mp4";
      var self = this;
      this.updateProgress(token, 5, "逐帧修复并录制", "请保持在小程序内；逐帧处理需要一些时间。");
      var result = await videoProcessor.processVideo({
        sourcePath: task.media.sourcePath,
        width: task.media.width,
        height: task.media.height,
        durationSec: task.media.durationSec,
        fps: task.media.fps,
        maskTimeline: maskTimeline,
        relaxIterations: POLICY.inpainter.relaxIterations,
        outPath: outPath,
        shouldCancel: function () { return token.cancelled; },
        onProgress: function (percent, title, detail) {
          if (self._op !== token) return;
          self.updateProgress(token, 5 + Math.round(percent * 0.9), title, detail);
        }
      });
      if (token.cancelled) throw processor.codedError("CANCELLED");
      var duration = Date.now() - token.startedAt;
      task.classification = maskCore.classification(maskCore.findVersion(task.masks, task.currentMaskId));
      task.output = {
        path: outPath,
        format: "mp4",
        width: result.width,
        height: result.height,
        bytes: result.bytes,
        durationSec: result.durationSec,
        hasAudio: result.hasAudio === true,
        validated: true,
        createdAt: Date.now()
      };
      task.elapsedMs = (task.elapsedMs || 0) + duration;
      task.timings.repairMs = duration;
      task.errorCode = "";
      task.errorStage = "";
      task.updatedAt = Date.now();
      var moved = machine.transition(task.state, "repair_done");
      if (!moved.ok) throw processor.codedError("UNKNOWN_ERROR");
      task.state = moved.state;
      workspace.saveTask(task);
      this._active = task;
      this.safeTrack("repair_ok", { stage: "repair", durationMs: duration, ok: true });
      this.renderTask(task);
    } catch (error) {
      if (outPath) {
        try { if (workspace.exists(outPath)) wx.getFileSystemManager().unlinkSync(outPath); } catch (cleanupError) {}
      }
      this.failOperation(task, token, error, "repair");
    } finally {
      if (this._op === token) this._op = null;
    }
  },

  onToggleAdd: function () {
    if (!this._active || this._active.state !== "review") return;
    var next = this.data.editMode === "add" ? "none" : "add";
    this._dragStart = null;
    this._lastDragPoint = null;
    this._removeStart = null;
    this._lastRemovePoint = null;
    this.setData({ editMode: next, draftStyle: "" });
    if (next === "add") {
      this.measureStage();
    }
  },

  onToggleRemove: function () {
    if (!this._active || this._active.state !== "review") return;
    if (!this.data.boxes.length) {
      wx.showToast({ title: "还没有可排除的区域", icon: "none" });
      return;
    }
    var next = this.data.editMode === "remove" ? "none" : "remove";
    this._dragStart = null;
    this._lastDragPoint = null;
    this._removeStart = null;
    this._lastRemovePoint = null;
    this.setData({ editMode: next, draftStyle: "" });
    // The tool row sits below the photo; refresh the viewport rect so hit
    // testing still maps the finger to the correct normalized point after
    // the page has scrolled.
    this.measureStage();
  },

  onPickPreviewTime: function (event) {
    var task = this._active;
    if (!task || task.state !== "review" || task.media.type !== "video") return;
    var sec = Number(event.currentTarget.dataset.sec);
    if (!Number.isFinite(sec)) return;
    this._reviewTimeSec = sec;
    this.renderTask(task);
  },

  onRangeBlur: function (event) {
    var task = this._active;
    if (!task || task.state !== "review" || task.media.type !== "video") return;
    var id = event.currentTarget.dataset.id;
    var field = event.currentTarget.dataset.field;
    var rawValue = event.detail && event.detail.value;
    var value = Number(rawValue);
    var version = maskCore.findVersion(task.masks || [], task.currentMaskId);
    var region = version && version.regions.filter(function (item) { return item.id === id; })[0];
    if (!region) return;
    var duration = Number(task.media.durationSec) || 0;
    var range = timelineCore.regionRange(region, duration);
    if (!Number.isFinite(value) || rawValue === "") {
      wx.showToast({ title: "请输入数字秒数", icon: "none" });
      this.renderTask(task);
      return;
    }
    var start = field === "start" ? value : range.startSec;
    var end = field === "end" ? value : range.endSec;
    start = Math.round(start * 10) / 10;
    end = Math.round(end * 10) / 10;
    if (start < 0 || end > duration + 0.05 || end - start < 0.1) {
      wx.showToast({ title: "需要 0 ≤ 开始 < 结束 ≤ " + formatSeconds(duration) + " 秒", icon: "none" });
      this.renderTask(task);
      return;
    }
    start = Math.max(0, Math.min(duration, start));
    end = Math.max(0, Math.min(duration, end));
    if (start === range.startSec && end === range.endSec) {
      this.renderTask(task);
      return;
    }
    var result = maskCore.updateRegionTimeRange(task.masks, task.currentMaskId, id, start, end, Date.now());
    if (!result) {
      wx.showToast({ title: "时间范围没有保存，请重试", icon: "none" });
      this.renderTask(task);
      return;
    }
    task.masks = result.versions;
    task.currentMaskId = result.version.id;
    task.classification = maskCore.classification(result.version);
    task.updatedAt = Date.now();
    this._active = task;
    workspace.saveTask(task);
    this.renderTask(task);
  },

  onPageScroll: function () {
    if (this.data.view !== "review") return;
    var self = this;
    if (this._scrollMeasureTimer) clearTimeout(this._scrollMeasureTimer);
    this._scrollMeasureTimer = setTimeout(function () {
      self._scrollMeasureTimer = null;
      self.measureStage();
    }, 40);
  },

  pointFromTouch: function (touch) {
    if (!touch || !this._stageRect || !this._stageRect.width || !this._stageRect.height) return null;
    return {
      x: clamp((touch.clientX - this._stageRect.left) / this._stageRect.width, 0, 1),
      y: clamp((touch.clientY - this._stageRect.top) / this._stageRect.height, 0, 1)
    };
  },

  rectStyleFromPoints: function (a, b) {
    var x0 = Math.min(a.x, b.x);
    var y0 = Math.min(a.y, b.y);
    var w = Math.abs(a.x - b.x);
    var h = Math.abs(a.y - b.y);
    return {
      rect: { x: x0, y: y0, w: w, h: h },
      style: "left:" + (x0 * 100).toFixed(3) + "%;top:" + (y0 * 100).toFixed(3) + "%;width:" + (w * 100).toFixed(3) + "%;height:" + (h * 100).toFixed(3) + "%;"
    };
  },

  onMaskTouchStart: function (event) {
    var mode = this.data.editMode;
    if (mode !== "add" && mode !== "remove") return;
    var touch = event.touches && event.touches[0];
    var point = this.pointFromTouch(touch);
    if (!point) { this.measureStage(); return; }
    if (mode === "add") {
      this._dragStart = point;
      this._lastDragPoint = point;
    } else {
      this._removeStart = point;
      this._lastRemovePoint = point;
    }
  },

  onMaskTouchMove: function (event) {
    var mode = this.data.editMode;
    var touch = event.touches && event.touches[0];
    if (mode === "remove") {
      if (!this._removeStart) return;
      var removePoint = this.pointFromTouch(touch);
      if (removePoint) this._lastRemovePoint = removePoint;
      return;
    }
    if (mode !== "add" || !this._dragStart) return;
    var point = this.pointFromTouch(touch);
    if (!point) return;
    this._lastDragPoint = point;
    var draft = this.rectStyleFromPoints(this._dragStart, point);
    this.setData({ draftStyle: draft.style });
  },

  onMaskTouchEnd: function (event) {
    var mode = this.data.editMode;
    var touch = event.changedTouches && event.changedTouches[0];
    if (mode === "remove") {
      if (!this._removeStart) return;
      var startPoint = this._removeStart;
      var endPoint = this.pointFromTouch(touch) || this._lastRemovePoint || startPoint;
      this._removeStart = null;
      this._lastRemovePoint = null;
      var rect = this._stageRect;
      var moveX = (endPoint.x - startPoint.x) * (rect ? rect.width : 0);
      var moveY = (endPoint.y - startPoint.y) * (rect ? rect.height : 0);
      if (Math.sqrt(moveX * moveX + moveY * moveY) > 14) {
        // A drag is not an exclude tap. Do not remove a region by accident.
        return;
      }
      var task = this._active;
      if (!task || task.state !== "review") return;
      var version = maskCore.findVersion(task.masks || [], task.currentMaskId);
      var region = maskCore.findRegionAtPoint(version, startPoint.x, startPoint.y)
        || maskCore.findRegionAtPoint(version, endPoint.x, endPoint.y);
      if (!region) {
        wx.showToast({ title: "请点一下绿色修复区域", icon: "none" });
        return;
      }
      this.applyMaskChange("remove", region.id);
      return;
    }
    if (mode !== "add" || !this._dragStart) return;
    var point = this.pointFromTouch(touch) || this._lastDragPoint || this._dragStart;
    var draft = this.rectStyleFromPoints(this._dragStart, point);
    this._dragStart = null;
    this._lastDragPoint = null;
    var rectPxW = draft.rect.w * (this._stageRect ? this._stageRect.width : 0);
    var rectPxH = draft.rect.h * (this._stageRect ? this._stageRect.height : 0);
    if (rectPxW < 18 || rectPxH < 14) {
      this.setData({ draftStyle: "" });
      wx.showToast({ title: "请拖动画出一个区域", icon: "none" });
      return;
    }
    this.applyMaskChange("add", draft.rect);
  },

  onMaskTouchCancel: function () {
    this._dragStart = null;
    this._lastDragPoint = null;
    this._removeStart = null;
    this._lastRemovePoint = null;
    if (this.data.draftStyle) this.setData({ draftStyle: "" });
  },

  // Kept as a keyboard/assistive and synthetic-tap fallback. Real touches are
  // handled on the layer itself because the layer owns the touch listeners.
  onRegionTap: function (event) {
    if (this.data.editMode !== "remove") return;
    var id = event.currentTarget.dataset.id;
    if (id) this.applyMaskChange("remove", id);
  },

  applyMaskChange: function (type, value) {
    var task = this._active;
    if (!task || task.state !== "review") return;
    var now = Date.now();
    var result;
    if (type === "add") {
      result = task.media.type === "video"
        ? maskCore.addUserRegion(task.masks, task.currentMaskId, value, now, { startSec: 0, endSec: task.media.durationSec })
        : maskCore.addUserRegion(task.masks, task.currentMaskId, value, now);
    } else {
      result = maskCore.removeRegion(task.masks, task.currentMaskId, value, now);
    }
    if (!result) {
      this.setData({ draftStyle: "" });
      return;
    }
    task.masks = result.versions;
    task.currentMaskId = result.version.id;
    task.classification = maskCore.classification(result.version);
    task.updatedAt = now;
    this._active = task;
    workspace.saveTask(task);
    this.renderTask(task);
  },

  onUndoMask: function () {
    var task = this._active;
    if (!task || task.state !== "review") return;
    var previousId = maskCore.undoVersion(task.masks, task.currentMaskId);
    if (previousId === task.currentMaskId) return;
    task.currentMaskId = previousId;
    var version = maskCore.findVersion(task.masks, previousId);
    task.classification = maskCore.classification(version);
    task.updatedAt = Date.now();
    this._active = task;
    workspace.saveTask(task);
    this.renderTask(task);
  },

  onConfirmRepair: function () {
    var task = this._active;
    if (!task || task.state !== "review" || this._op) return;
    if (Date.now() >= task.expiresAt) { this.finishActive("expired", "工作文件已超过 24 小时，已自动清理。"); return; }
    var version = maskCore.findVersion(task.masks, task.currentMaskId);
    var result = machine.transition(task.state, "confirmation", { hasMask: maskCore.hasRegions(version) });
    if (!result.ok) {
      wx.showToast({ title: errors.messageFor(result.errorCode), icon: "none" });
      return;
    }
    task.state = result.state;
    task.errorCode = "";
    task.errorStage = "";
    task.output = null;
    task.updatedAt = Date.now();
    this._active = task;
    workspace.saveTask(task);
    this.renderTask(task);
    if (task.media.type === "video") this.runVideoRepair(task);
    else this.runRepair(task);
  },

  onCancelCurrent: function () {
    var task = this._active;
    if (!task || this._saving) return;
    if (task.state === "detecting" || task.state === "processing") {
      if (this._op && !this._op.cancelled) {
        this._op.cancelled = true;
        this._op.reason = "user";
        this.setData({ cancelling: true });
      }
      return;
    }
    var notice = task.state === "ready" ? "已放弃这次结果，临时文件已清理。" : "已取消，本机临时文件已清理。";
    this.finishActive("cancelled", notice);
  },

  finishActive: function (outcome, notice) {
    var task = this._active;
    if (!task) return;
    var now = Date.now();
    var cleaned = false;
    try { cleaned = workspace.removeTaskDir(task.id); } catch (error) {}
    var summary = summaryCore.buildSummary(task, outcome, now, POLICY);
    try { workspace.addSummary(summary); } catch (error) {}
    try { workspace.clearTask(); } catch (error) {}
    this._active = null;
    this._op = null;
    this._saving = false;
    this._starting = false;
    this._strokeCache = null;
    this._reviewTimeSec = null;
    this._dragStart = null;
    this._lastDragPoint = null;
    this._removeStart = null;
    this._lastRemovePoint = null;
    if (this._scrollMeasureTimer) {
      clearTimeout(this._scrollMeasureTimer);
      this._scrollMeasureTimer = null;
    }
    this.syncPrefs();
    this.refreshSummaries();
    var fields = Object.assign(emptyWorkFields(), { view: "home" });
    fields.homeNotice = notice || (cleaned ? "" : "临时文件未能全部清理，将在下次启动时继续清理。");
    this.setData(fields);
  },

  onRetryCurrent: function () {
    var task = this._active;
    if (!task || this._op || (task.state !== "failed" && task.state !== "interrupted")) return;
    if (Date.now() >= task.expiresAt) { this.finishActive("expired", "工作文件已超过 24 小时，已自动清理。"); return; }
    var moved = machine.transition(task.state, "retry", { errorStage: task.errorStage });
    if (!moved.ok) return;
    task.state = moved.state;
    task.errorCode = "";
    task.errorStage = "";
    task.updatedAt = Date.now();
    this._active = task;
    if (moved.state === "detecting") {
      task.masks = [];
      task.currentMaskId = "";
      task.classification = "auto";
      if (task.media.type === "video") {
        task.media.posterPath = "";
        task.media.previewFrames = [];
        this._reviewTimeSec = null;
      }
      this._strokeCache = null;
      workspace.saveTask(task);
      this.renderTask(task);
      if (task.media.type === "video") this.runVideoDetection(task);
      else this.runDetection(task);
    } else {
      workspace.saveTask(task);
      this.renderTask(task);
      if (task.media.type === "video") this.runVideoRepair(task);
      else this.runRepair(task);
    }
  },

  onAdjustAfterFailure: function () {
    var task = this._active;
    if (!task || this._op) return;
    var moved = machine.transition(task.state, "return_to_review", { errorStage: task.errorStage });
    if (!moved.ok) return;
    task.state = moved.state;
    task.errorCode = "";
    task.errorStage = "";
    task.updatedAt = Date.now();
    this._active = task;
    workspace.saveTask(task);
    this.renderTask(task);
  },

  onUndoResult: function () {
    var task = this._active;
    if (!task || task.state !== "ready" || this._saving) return;
    var moved = machine.transition(task.state, "undo_result");
    if (!moved.ok) return;
    if (task.output && task.output.path) {
      try { if (workspace.exists(task.output.path)) wx.getFileSystemManager().unlinkSync(task.output.path); } catch (error) {}
    }
    task.output = null;
    task.state = moved.state;
    task.errorCode = "";
    task.errorStage = "";
    task.updatedAt = Date.now();
    this._active = task;
    workspace.saveTask(task);
    this.renderTask(task);
  },

  onToggleOriginal: function () {
    this.setData({ compareOriginal: !this.data.compareOriginal });
  },

  onSaveToAlbum: async function () {
    var task = this._active;
    if (!task || task.state !== "ready" || !task.output || this._saving) return;
    this._saving = true;
    var startedAt = Date.now();
    var devtools = false;
    try {
      var device = typeof wx.getDeviceInfo === "function" ? wx.getDeviceInfo() : {};
      devtools = device.platform === "devtools";
    } catch (error) {}
    this.setData({ saving: true, saveError: "", saveErrorCode: "" });
    try {
      await new Promise(function (resolve, reject) {
        var settled = false;
        var timer = null;
        function finish(error, ok) {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (ok) resolve();
          else reject(error);
        }
        // The DevTools simulator has no real photo library. Its API may never
        // invoke the callback, so only in the simulator we time the attempt out
        // and show the recoverable failure state instead of hanging forever.
        if (devtools) {
          timer = setTimeout(function () {
            finish({ errMsg: "saveImageToPhotosAlbum:fail devtools simulator timeout" }, false);
          }, 2200);
        }
        try {
          var saveOptions = {
            filePath: task.output.path,
            success: function () { finish(null, true); },
            fail: function (error) { finish(error, false); }
          };
          if (task.media.type === "video") wx.saveVideoToPhotosAlbum(saveOptions);
          else wx.saveImageToPhotosAlbum(saveOptions);
        } catch (error) {
          finish(error, false);
        }
      });
      var now = Date.now();
      var summary = summaryCore.buildSummary(task, "saved", now, POLICY);
      try { workspace.removeTaskDir(task.id); } catch (error) {}
      try { workspace.addSummary(summary); } catch (error) {}
      try { workspace.clearTask(); } catch (error) {}
      this.safeTrack("save_ok", { stage: "album", durationMs: now - startedAt, ok: true });
      this._active = null;
      this._op = null;
      this._saving = false;
      this._strokeCache = null;
      this.syncPrefs();
      this.refreshSummaries();
      this.setData(Object.assign(emptyWorkFields(), { view: "saved" }));
    } catch (error) {
      var message = (error && error.errMsg) ? String(error.errMsg).toLowerCase() : "";
      var code = (message.indexOf("auth") !== -1 || message.indexOf("deny") !== -1 || message.indexOf("permission") !== -1)
        ? "ALBUM_PERMISSION_DENIED"
        : "ALBUM_SAVE_FAILED";
      this._saving = false;
      this.safeTrack("save_error", { stage: "album", durationMs: Date.now() - startedAt, errorCode: code, ok: false });
      this.setData({ saving: false, saveError: errors.messageFor(code), saveErrorCode: code });
    }
  },

  onOpenSettingsForPermission: function () {
    var self = this;
    wx.openSetting({
      success: function () { self.setData({ saveError: "", saveErrorCode: "" }); },
      fail: function () {}
    });
  },

  onFinishSaved: function () {
    this.setData(Object.assign(emptyWorkFields(), { view: "home", homeNotice: "" }));
    this.syncPrefs();
    this.refreshSummaries();
  },

  onOpenRecordsFromSaved: function () {
    wx.navigateTo({ url: "/pages/records/index" });
  }
});
