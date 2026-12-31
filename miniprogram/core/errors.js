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
  VIDEO_DEVTOOLS_UNSUPPORTED: "微信开发者工具不支持视频逐帧编码，请用真机微信打开体验。",
  VIDEO_DEVICE_UNSUPPORTED: "当前微信版本或设备暂不支持端侧视频处理，请升级微信后再试。",
  VIDEO_FORMAT_UNSUPPORTED: "首版视频仅支持 MP4 / H.264，请换一个 MP4 视频。",
  VIDEO_TOO_SHORT: "视频太短，首版需要 1–15 秒的视频。",
  VIDEO_TOO_LONG: "视频超过 15 秒，请先剪短到 15 秒以内再试。",
  VIDEO_TOO_LARGE: "视频超过 60MB，请换一个更短或更小的视频。",
  VIDEO_DIMENSION_TOO_LARGE: "视频长边超过 1280 像素，请先缩小后再试。",
  VIDEO_TOO_SMALL: "视频尺寸太小，至少需要 64×64 像素。",
  VIDEO_ODD_DIMENSIONS: "视频宽高需要是偶数像素，请重新导出后再试。",
  VIDEO_FPS_TOO_HIGH: "视频帧率超过 30fps，请先降低帧率后再试。",
  VIDEO_DECODE_FAILED: "视频读取失败，请确认是 MP4 / H.264 短视频后重试。",
  VIDEO_ENCODE_FAILED: "视频逐帧导出失败，请重试或换一个更短的视频。",
  VIDEO_AUDIO_MERGE_FAILED: "原声合并失败，没有生成成片，请重试。",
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
