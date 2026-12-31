# 短视频端侧修复：PoC 交接单（未启用）

状态：**未实现进首版 UI，`POLICY.video.enabled=false`。** 本文记录已验证的平台事实、可复用的纯模块，以及必须在真实 Android/iPhone 上完成的验证步骤。不得因为下面的 API 存在就对外宣称视频可用。

## 1. 已验证事实

- 2026-12-30 在 Windows 微信开发者工具 `2.02.2612020`、基础库 `3.18.3`、`platform=devtools` 中探测（见 `evidence/video-capability-probe.json`）：
  - `wx.createVideoDecoder`、`wx.createMediaRecorder`、`wx.createMediaContainer`、`wx.createOffscreenCanvas` 都是 function；
  - 可以创建离屏 WebGL canvas 并取得 `webgl` 上下文；
  - 可以创建 `MediaRecorder`，但 `recorder.start()` 的 Promise 被拒绝，消息为“**开发者工具暂时不支持此 API 调试，请使用真机进行开发**”。
- 当前没有连接的 Android 设备（`adb devices` 为空），也没有已有 AVD；没有 iPhone 或 Mac 环境。
- 因此不能验证视频解码的实际像素格式、PTS 单位、MediaRecorder 请求帧节奏、MediaContainer 合轨后的原声完整性和真实机型性能。**视频仍延期，图片链路不受影响。**

## 2. 候选端侧链路（据官方文档与公开实现整理，待真机证实）

官方能力：

- [VideoDecoder](https://developers.weixin.qq.com/miniprogram/dev/api/media/video-decoder/VideoDecoder.html) / [getFrameData](https://developers.weixin.qq.com/miniprogram/dev/api/media/video-decoder/VideoDecoder.getFrameData.html)：逐帧解码；`start()` 是 Promise；`getFrameData()` 同步返回 `{width,height,data,pkPts,...}` 或 null。
- [wx.createMediaRecorder](https://developers.weixin.qq.com/miniprogram/dev/api/media/media-recorder/wx.createMediaRecorder.html) / [MediaRecorder.requestFrame](https://developers.weixin.qq.com/miniprogram/dev/api/media/media-recorder/MediaRecorder.requestFrame.html)：记录 WebGL 渲染帧并导出视频；可用离屏 WebGL canvas，2D 离屏 canvas 不支持；示例为 `requestFrame` 后渲染。码率上限 3000kbps、最小 600kbps。
- [MediaContainer](https://developers.weixin.qq.com/miniprogram/dev/api/media/video-processing/MediaContainer.html)：`extractDataSource`、`addTrack`、`export` 组合音视频轨；同一 `MediaContainer` 内的 `MediaTrack` 强绑定该容器，不能把别的容器抽出的轨直接搬过来。

候选处理顺序：

1. 用系统选择器或 `wx.getVideoInfo` 获取本机视频的宽高、时长等，不读取/上传到服务器。
2. 用 `VideoDecoder` 取参考帧做水印检测；若水印只在部分时段出现，需在多处取样合并区域并请用户确认。
3. 复用本项目的遮罩版本与按笔画细化的孔洞掩码；逐帧 `inpaint` 后写入 WebGL 纹理，再由 `MediaRecorder` 逐帧录制为中间视频。
4. 用 `MediaContainer` 把中间视频的画面轨与原视频的音轨放入**同一个容器**导出 MP4；原视频无音轨时需要明确处理策略，不能静默丢失/伪造音轨。
5. 校验导出视频可读、尺寸/时长符合声明；提醒用户实际检查音轨。失败不得留下假成功或临时半成品。

注意：第三方离线项目对 `getFrameData()` 返回 RGBA、`MediaRecorder.requestFrame` 部分机型不回调、PTS 可能为秒/毫秒/微秒等给出过踩坑说明；这些属于**待验证经验**，不是已在本环境证实的事实。

## 3. 本轮新增的可测试纯模块

`miniprogram/experimental/video/frame-pipeline.js`（**未被页面或服务引用，不会在首版触发视频处理**）：

- `fitOutputSize(width,height,maxEdge)`：不放大输入；限制长边并取偶数。候选 PoC 上限为长边 1280（16:9 即 1280×720）。
- `validateVideoInspection(info, limits)`：候选 PoC 包线为时长 1–15 秒、长边 ≤1280、大小 ≤60MB。**这些只是 PoC 起始上限，不是产品承诺，也尚未写入 `POLICY.video`。**
- `createFrameProcessor({width,height,holeMask,relaxIterations})`：给同一遮挡区域反复处理多帧；每次复制输入帧、只在 mask 内写入，原解码缓冲与 mask 不变。复用了已在图片链路验证的 `core/inpaint`。
- 测试在 `tests/video-plan.test.js`：尺寸取整/上限、PoC 包线、跨帧复用不改遮罩/不改原帧、异常入参拒绝。

若真机证明这条路线可行，仍需单独完成并验证：

- WebGL 渲染与 MediaRecorder 逐帧调度适配器（处理超时、无回调、取消、内存回收、后台中断）；
- MediaContainer 音轨合并与失败处理；
- 当 Long Edge >1280 时的分辨率取舍：MediaRecorder 候选上限会**降低**原分辨率，这与当前 `spec.md` 的“成片保持原分辨率”不同；要么首版只接受 ≤1280 长边输入，要么修订规格/另选编码方案，不能默默降分辨率；
- 视频输入上限（当前规格拟 60 秒/1080p/200MB）与首版真实 PoC 包线（1–15 秒/长边 1280/60MB）的差异需要产品或技术书面决定；
- 状态模型增加 video 媒体类型、视频预览/保存/撤销、视频工作文件生命周期、摘要 mediaType 与诊断字段；
- 在至少一台 Android 与一台 iPhone 上验证解码、录制、原声、无声源、取消、权限、24 小时清理和盲评。

## 4. 下一步真机验证清单

- [ ] 真机确认 `getFrameData()` 的实际像素格式、每帧 buffer 大小与 PTS 单位。
- [ ] 真机验证离屏 WebGL1 canvas + `MediaRecorder` 能逐帧录制并导出；记录 `requestFrame` 是 Promise 风格、回调风格还是超时。
- [ ] 验证 `MediaContainer` 同容器合轨后原声可听、音画时长基本一致；无音轨原视频返回明确状态。
- [ ] 验证短 MP4/H.264 输入（横/竖、有/无音轨）和取消/中断后的释放、临时文件清理。
- [ ] 测量参考机型的处理耗时、内存、发热，再冻结视频支持机型和规格。
- [ ] 只有在以上通过后，才将 `POLICY.video.enabled` 打开并接入页面与保存相册。

在此之前，首页继续显示“短视频端侧修复仍在验证中，首版先支持图片”，不提供可点击却必然失败的视频入口。
