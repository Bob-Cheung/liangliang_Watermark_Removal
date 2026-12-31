# 短视频端侧修复：实现说明与真机验证交接（v1.1.0）

状态：**短视频入口与端侧流程已实现，但尚未在真实 Android/iPhone 上验证。** `POLICY.video.enabled=true`，页面只在 API 可用且非 DevTools 的真机上开放视频选择；Windows 微信开发者工具中固定显示“需真机”，点击只提示原因。

不得因为 mock 测试通过或 API 名称存在，就宣称真实视频去水印已经可用、验收通过或可以上线。

## 1. 已确认的平台事实

- 2026-12-30 在 Windows 微信开发者工具 `2.02.2612020`、基础库 `3.18.3`、`platform=devtools` 中探测（见 `evidence/video-capability-probe.json`）：
  - `wx.createVideoDecoder`、`wx.createMediaRecorder`、`wx.createMediaContainer`、`wx.createOffscreenCanvas` 都是 function；
  - 可以创建离屏 WebGL canvas 并取得 `webgl` 上下文；
  - 可以创建 `MediaRecorder`，但 `recorder.start()` 的 Promise 被拒绝，消息为“**开发者工具暂时不支持此 API 调试，请使用真机进行开发**”。
- 当前没有连接的 Android 设备（`adb devices` 为空），也没有可用 AVD；没有 iPhone 或 Mac 环境。
- 因此真实设备的解码像素格式、PTS 单位、请求帧节奏、MP4 产物、合轨原声、性能与资源释放均待实测。

## 2. 已实现的流程与边界（用户已接受）

- 入口：首页“选择视频”；在受支持真机上调用 `wx.chooseMedia({ mediaType:['video'], sourceType:['album'] })`。
- 包线：**MP4 / H.264，1–15 秒，≤60MB，长边 ≤1280px，宽高为偶数，帧率 ≤30fps**；保持输入画面分辨率输出 MP4，并**保留原视频音轨**（原视频无声则成片无声）。策略在 `core/policy.js` 的 `video` 与 `validateVideo`。
- 流程：`VideoDecoder` 顺序解码首个/中间/接近结尾的参考帧 → 用现有检测器找到自动区域（复用遮罩版本、人工补画/排除/撤回）→ 用户确认 → 对全部帧复用同一固定孔洞遮罩 → 逐帧 `core/inpaint` 修复 → 离屏 WebGL1 绘制 → `wx.createMediaRecorder` 逐帧录制（3000kbps，最多 30fps）→ `wx.createMediaContainer` 提取原视频音轨并与处理后画面轨放入**同一容器**导出 → `wx.getVideoInfo` 校验尺寸/时长 → 结果页 `<video>` 预览、撤销/放弃 → `wx.saveVideoToPhotosAlbum` 保存。
- 原视频有音轨但提取/合并/导出失败时明确报错，不静默输出无声成片；原视频本身无音轨时输出无声并记录 `hasAudio=false`。
- 固定遮罩、固定位置，不支持移动/追主体/逐帧变化/满屏平铺水印；不支持转场/滤镜等复杂编辑。
- 平台实现文件：`miniprogram/services/video-processor.js`；页面接入在 `miniprogram/pages/index/index.js`、`index.wxml`、`index.wxss`；摘要与记录支持 `mediaType=video`。

## 3. 已做的非真机验证

- `npm test`（49 项）：视频策略边界、能力门控、PTS/轨道归一化、采样过程、fake-adapter `processVideo` 全流程（每帧修复并上传纹理、掩码外不变、录制帧计数、audio/video 合轨、原声 case、输出校验与临时清理）。
- `npm run e2e:video-mock`（5 步通过）：在微信开发者工具中跑真实页面、真实检测器、真实 inpaint、真实 WebGL1 渲染、真实存储/摘要；只在模拟器内存中替换 `VideoDecoder / MediaRecorder / MediaContainer / saveVideoToPhotosAlbum`。证据 `evidence/video-adapter-e2e.json` 明确标记为 mock，截图中的黑色播放器不代表成片效果。
- `npm run e2e:simulator`（26 步）：视频入口在 DevTools 中可见且被正确门控，不创建任务；图片全量回归仍通过。
- **以上均不等于真实解码/编码验证。** mock 产物是占位文件，不是可播放视频；没有真实视频去水印成片证据。

## 4. 需要在真机验证的高风险假设

1. `VideoDecoder.getFrameData()` 返回的像素是否为紧密 RGBA（代码按 `width*height*4` 校验，不符则 `VIDEO_DECODE_FAILED`）；解码帧宽高是否与 `getVideoInfo` 一致（包括竖屏旋转元数据）。
2. `VideoDecoder.start({source,mode:1})`、`getFrameData()`（同步、null 重试）、`ended` 事件与 `stop/remove` 是否可用；PTS 单位推断（秒/毫秒/微秒）是否准确。
3. `MediaRecorder` 仅接受离屏 WebGL1 canvas；当前按官方示例顺序 `await requestFrame(); renderer.draw(frame);` 逐帧绘制，`stop()` 返回或 `stop` 事件带回临时路径。部分机型是否存在 `requestFrame` 不回调/首帧丢失/停止挂起，需要实测。
4. `getVideoInfo` 的 `type/fps/duration/width/height` 字段稳定性和 `format=mp4` 路径回退；音轨轨道的字段命名为 `kind/type/...` 的兼容处理。
5. 同一容器内 `extractDataSource(原视频)` 取音轨 + `extractDataSource(录制视频)` 取画面轨、`addTrack`、`export` 的真实行为和产物时长；合轨成功后原声是否可听、口型/时长基本一致。
6. 输出码率 3000kbps/分辨率与观感、逐帧修复是否有闪烁/残影、处理耗时/内存/发热、长边 1280×15s 最坏情况。
7. 取消、切后台、锁屏、销毁页面后的解码器/录制器释放与临时文件清理；24 小时补清；`saveVideoToPhotosAlbum` 授权拒绝/成功和真实相册结果。
8. WebGL 纹理方向、颜色/透明度、竖屏输出是否上下颠倒或宽高互换。

## 5. 真机验证步骤

1. 用真机微信（基础库 ≥2.16.1，实际建议较新版本）打开小程序；确认首页视频入口显示“保留原声”而非“需真机”。
2. 准备自有或授权短视频：先测 3 秒、1280×720/30fps、带声音的 MP4/H.264，录屏检查准备、确认、处理、播放、保存全流程；再测竖屏、无音轨、1 秒/15 秒边界和非零起始音频。
3. 记录设备型号/系统/微信版本/基础库、处理耗时、峰值内存/发热、失败码；检查输出视频可播放、方向正确、时长接近输入、原声在、水印消失；抽查首/中/尾帧和逐帧是否有闪烁。
4. 测超限拒绝（>15秒、>60MB、长边>1280、奇数宽高、>30fps、非 MP4）无任务/无文件；后台/取消/权限拒绝后清理且可重试。
5. 验证 `wx.saveVideoToPhotosAlbum` 的真实成功结果，相册视频可播放且含原声；检查工作目录清理与摘要 `mediaType=video`。
6. 若真机链路失败，保持视频入口关闭/提示不可用并修复，不得自动改用上传或云端；成功后再更新验证报告与 README 的“已验证”状态。

## 6. 参考文档（外部，仅作 API 依据）

- [VideoDecoder](https://developers.weixin.qq.com/miniprogram/dev/api/media/video-decoder/VideoDecoder.html) / [getFrameData](https://developers.weixin.qq.com/miniprogram/dev/api/media/video-decoder/VideoDecoder.getFrameData.html)
- [wx.createMediaRecorder](https://developers.weixin.qq.com/miniprogram/dev/api/media/media-recorder/wx.createMediaRecorder.html) / [requestFrame](https://developers.weixin.qq.com/miniprogram/dev/api/media/media-recorder/MediaRecorder.requestFrame.html)
- [MediaContainer](https://developers.weixin.qq.com/miniprogram/dev/api/media/video-processing/MediaContainer.html)
- [wx.saveVideoToPhotosAlbum](https://developers.weixin.qq.com/miniprogram/dev/api/media/video/wx.saveVideoToPhotosAlbum.html)
