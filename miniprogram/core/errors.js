/**
 * Stable, non-sensitive error categories. User-facing copy lives here so the
 * engine, coordinator and diagnostics never need to transport raw error text.
 */

var MESSAGES = {
  UNSUPPORTED_FORMAT: "暂不支持这张图片的格式，请选择 JPG、PNG 或 WebP 图片。",
  IMAGE_TOO_LARGE: "图片超过 20MB，请换一张更小的图片。",
  IMAGE_DIMENSION_TOO_LARGE: "图片长边超过 4096 像素，请先缩小后再试。",
  IMAGE_TOO_SMALL: "图片尺寸太小，至少需要 64×64 像素。",
  DEVICE_UNSUPPORTED: "当前微信版本暂不支持本机图像处理所需的能力。",
  VIDEO_DEFERRED: "短视频修复仍在验证中，首版先支持图片。",
  INVALID_OPERATION: "当前状态不能执行这个操作，请刷新后重试。",
  NO_CONFIRMED_REGION: "请至少确认一处修复区域。",
  REGION_TOO_LARGE: "选定范围过大，请缩小补画区域后再试。",
  DETECTION_FAILED: "自动识别没有完成，请重试。",
  DETECTION_EMPTY: "没有识别到明确的水印，你可以补画区域或换一张图片。",
  REPAIR_FAILED: "这次修复没有完成，请重试或缩小修复范围。",
  MASK_NO_BOUNDARY: "修复范围覆盖了整个画面，无法完成修复。",
  EXPORT_FAILED: "修复结果导出失败，请重试。",
  EXPORT_INVALID: "修复结果校验未通过，已作废，请重试。",
  ALBUM_PERMISSION_DENIED: "未获得相册权限，无法保存到相册。",
  ALBUM_SAVE_FAILED: "保存到相册失败，请稍后重试。",
  CANCELLED: "已取消本次处理。",
  INTERRUPTED: "小程序已退到后台，本次处理被中断，请重试或取消。",
  STORAGE_FAILED: "本机存储空间不足或写入失败，请清理空间后重试。",
  MEMORY_FAILED: "图片过大或设备内存不足，处理没有完成。",
  UNKNOWN_ERROR: "遇到了意外问题，请重试。"
};

function messageFor(code) {
  if (code && MESSAGES[code]) return MESSAGES[code];
  return "遇到了意外问题，请重试。";
}

function normalizeErrorCode(code) {
  if (code && MESSAGES[code]) return code;
  return "UNKNOWN_ERROR";
}

module.exports = {
  MESSAGES: MESSAGES,
  messageFor: messageFor,
  normalizeErrorCode: normalizeErrorCode
};
