# 净印 JINGYIN

**微信小程序 · 端侧图片 / 短视频去水印 · 图片已验证 · 视频待真机实测**

净印是一款在手机本地完成去水印的微信小程序：选一张自己创作或已获授权的图片，或一段符合首版范围的短视频，自动标出固定位置的文字/Logo 水印，由用户确认、补画或排除修复区域，再在端侧修复背景，对照原片并主动保存到相册。**免费、免登录、素材不上传、不依赖云端服务。**

> **当前状态：开发验证版，不是可直接发布的完整版本。**
> 图片主流程已在微信开发者工具中编译、运行并验证。短视频入口与端侧流程（多时间点采样检测 → 每个区域设置生效起止秒 → 逐帧按时间段修复 → WebGL 录制 → 合并原声 → 保存视频到相册）已接入，但**尚未在真实 Android / iPhone 上验证**；开发者工具中入口会明确显示“需真机”，不会假装可编码。修复引擎是本地扩散补全（不是神经网络生成模型）；真实相册保存成功和人工盲评门槛仍待验证。详见 [验证报告](docs/validation-report.md)。

## 界面截图

以下截图来自微信开发者工具中实际运行的小程序界面，示例素材由项目脚本生成。为便于 README 阅读，展示图由 149×321 的实际截屏等比放大为 298×642，未修改界面内容；点击图片可查看大图。

<table>
  <tr>
    <td align="center"><a href="docs/screenshots/01-home.png"><img src="docs/screenshots/01-home.png" width="235" alt="净印首页"></a><br><sub>首页：图片 / 视频入口、授权与示例</sub></td>
    <td align="center"><a href="docs/screenshots/02-review.png"><img src="docs/screenshots/02-review.png" width="235" alt="区域确认"></a><br><sub>区域确认：补画、排除、撤回</sub></td>
    <td align="center"><a href="docs/screenshots/03-result.png"><img src="docs/screenshots/03-result.png" width="235" alt="修复结果"></a><br><sub>修复完成：对照原图、撤销或保存</sub></td>
  </tr>
  <tr>
    <td align="center"><a href="docs/screenshots/04-saved.png"><img src="docs/screenshots/04-saved.png" width="235" alt="保存成功"></a><br><sub>保存成功：工作文件已清理</sub></td>
    <td align="center"><a href="docs/screenshots/05-records.png"><img src="docs/screenshots/05-records.png" width="235" alt="处理记录"></a><br><sub>处理记录：只留无画面摘要</sub></td>
    <td align="center"><a href="docs/screenshots/06-settings.png"><img src="docs/screenshots/06-settings.png" width="235" alt="设置与说明"></a><br><sub>设置：隐私、能力范围与诊断开关</sub></td>
  </tr>
</table>

<sub>其他界面截图：[无水印对照状态](docs/screenshots/07-no-watermark.png)、[程序生成的完整示例成片](evidence/e2e-ridge-result.png)。</sub>

## 功能

- **自动识别 + 人工兜底**：本机启发式检测固定位置的文字或 Logo 水印，支持多个区域和半透明叠加；用户无需预先圈选，可在确认页“补画漏检”“排除误检”“撤一步”。
- **短视频端侧流程（待真机验证）**：MP4 / H.264 短视频在本机用 `VideoDecoder` 解码；按时间采样参考帧检测水印，自动把不同位置的水印分成带生效起止秒的区域（可手动修改）。确认页可切换参考画面，每条区域只在设定时间段内逐帧本地修复，空白时段保持原画面；经离屏 WebGL1 画布由 `MediaRecorder` 录成画面轨，再用 `MediaContainer` 与原视频音轨合并导出 MP4。无云端转码，也不因编码失败改用上传。
- **遮罩版本管理**：自动结果为只读版本，补画、排除都会生成新版本；撤销可回到之前的精确版本；最终采用纯自动还是人工修正会分开记录。
- **端侧背景修复**：仅对确认后的水印笔画/补画区域做本地扩散补全，遮罩外像素不改动；不调用网络或云端推理。
- **预览与保存**：修复后可切换原图对照、撤销成片重新调整；用户主动保存到相册。保存失败、权限拒绝或模拟器回调超时会保留结果，可重试。
- **隐私优先**：无登录、无支付、无账号体系、无云端素材或任务接口；不上传原片、遮罩、成片或水印位置。
- **本地留存规则**：工作文件在保存成功、取消/放弃或 24 小时后清理（下次启动补清）；任务摘要保留约 30 天，不含画面、原文件名、缩略图、遮罩或水印位置，可一键清空；相册成片由用户管理。
- **匿名诊断**：默认关闭；开启后只允许机型/版本、阶段耗时、错误码、成败等白名单字段。当前没有配置远端接收地址，开启时只保存在本机、不发送。

## 快速开始

### 1. 打开项目

1. 安装并登录 [微信开发者工具](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html)。
2. 导入本仓库根目录；`project.config.json` 已指定 `miniprogramRoot: "miniprogram/"`。
3. 如提示 AppID 无权限，用自己的小程序 AppID/测试号替换 `project.config.json` 的 `appid`，或在开发者工具中重新选择 AppID。
4. 建议基础库 **3.18.3**（本项目验证版本；最低要求 2.16.1）。本项目是原生小程序，**运行时不需要 `npm install` 或构建步骤**。
5. 点击“编译”。模拟器打开首页后即可体验。

### 2. 使用流程

1. 首页先点选“只去除你有权处理的水印”，确认素材为本人创作或已获合法授权。
2. 点“选择图片”，或在示例卡片中点“晨雾山谷 / 潮汐手帖”体验；在兼容真机微信中也可点“选择视频”。
3. 自动识别完成后查看绿色区域。图片没有时间轴；视频可在“参考画面”时间条切换时间，查看该时刻生效的绿色区域，并在“区域生效时间”里修改每条区域的起止秒（例如第一处填 0–5、第二处填 10–15）。
   - **补画漏检**：点按后在照片上按住拖动，框出漏掉的水印区域。
   - **排除误检**：点按后在照片上点一下绿色区域（拖动超过阈值不会误删）。
   - **撤一步**：撤回上一次区域调整。
4. 点“确认并开始修复”。处理中保持在小程序内；切后台或锁屏会中断本次处理，可回来后重试或取消。
5. 在结果页切换“修复后 / 原片”对照；可“撤销成片”重新调整，或点“保存到相册”。视频结果页播放的是保留原声的修复成片；开发者工具中无法完成视频真实编码。
6. 保存成功后工作文件被清理，只留下不含画面的处理摘要；可在首页或记录页查看/清空。

> 保存到相册首次会申请系统相册权限。微信开发者工具模拟器没有真实相册，自动化中以运行时回调 stub 验证成功分支；失败/拒绝后的界面分支可直接复现。视频同样如此。

## 首版支持范围

| 项目 | 当前实际支持 |
|---|---|
| 图片 | JPG / PNG / WebP，单张 ≤20MB，边长 64–4096px |
| 短视频（已接入，待真机验证） | 仅 **MP4 / H.264**；1–15 秒；≤60MB；长边 ≤1280px；宽高为偶数；帧率 ≤30fps。保持输入分辨率输出 MP4，并保留原视频音轨；原视频无声则成片无声。需要兼容真机；开发者工具因 `MediaRecorder` 不可用而禁用视频入口 |
| 水印 | 固定位置的文字 / Logo 词标，单个或多个、半透明。视频支持两段式/多段式出现：不同位置可分别设置生效起止秒（如 0–5 秒左上、10–15 秒右下），中间没有区域的时段保持原画面；不支持区域内部移动、动画、满屏平铺、随主体形变或与画面融合的水印 |
| 使用范围 | 本人创作或已获合法授权的素材；不用于去除平台版权标识、他人版权水印或规避技术保护措施 |
| 输出 | 图片保持原分辨率 PNG；视频保持画面分辨率 MP4 并保留原声（无声源保持无声）；不添加可见标识；只修复经用户确认的遮罩区域 |
| 任务 | 一次一个素材，前台逐项操作；不支持批量、后台或锁屏继续处理 |
| 短视频真机验证 | **尚未完成**。当前没有可用 Android / iPhone；开发者工具实测 `MediaRecorder.start()` 被拒绝（“暂不支持此 API 调试，请用真机”）。实现细节、风险与待测清单见 [video-poc-handoff.md](docs/video-poc-handoff.md) |
| 实况图 Live Photo | 暂不支持完整保留实况效果。官方 `chooseMedia` 在基础库 3.19.1 起可读取封面与动态视频，但目前未找到仅靠小程序 API 配对写回实况照片的公开能力；详见验证报告 |
| 其他 | 无登录、无支付/会员、无配额、无跨设备同步 |

## 验证与测试

| 检查 | 结果 | 证据 |
|---|---|---|
| `npm test` | **55 / 55 通过** | 状态机、遮罩版本/点选命中、策略边界、检测、修复、摘要脱敏、诊断白名单、过期清理、视频时间段采样/推断/遮罩、fake-adapter 全流程 |
| `npm run e2e:simulator` | **26 / 26 步通过**，0 未处理异常 | [simulator-e2e.json](evidence/simulator-e2e.json) · [日志](evidence/simulator-e2e.log) |
| `npm run e2e:video-mock` | **8 步通过**（模拟平台适配器） | [video-adapter-e2e.json](evidence/video-adapter-e2e.json) · [日志](evidence/video-adapter-e2e.log) |
| `npm run benchmark` | 5 个水印合成样片检出、无水印对照 0 检出；遮罩外改动 0 | [benchmark-results.json](evidence/benchmark-results.json) |
| `npm run audit:privacy` | 带 GPS EXIF 的 JPEG 经真实流程 → PNG 无 EXIF 残留 | [privacy-audit.json](evidence/privacy-audit.json) |
| `npm run check:delivery` | 通过 | 无业务网络 API / cloud / web-view；小程序源码与资源约 536KB |
| `npm run probe:video` | 模拟器明确拒绝 `MediaRecorder.start()` | [video-capability-probe.json](evidence/video-capability-probe.json) |

视频 mock 测试只在模拟器内存中替换 `VideoDecoder`、`MediaRecorder`、`MediaContainer` 与视频相册写入 API；真实的页面逻辑、状态机、检测、修复、WebGL 渲染、存储和摘要逻辑都实际运行。**它不能代替真机解码/编码验证**。`npm run e2e:simulator`、`npm run e2e:video-mock`、`npm run audit:privacy` 会清空模拟器里的测试数据并需要已由开发者工具打开的自动化端口 `9427`；**不要对真实用户数据运行**。Node 仅用于测试和构建辅助，运行时没有 npm 依赖。

```powershell
npm install
npm test
npm run benchmark
npm run check:delivery
npm run e2e:simulator   # 需要微信开发者工具自动化端口 9427
npm run e2e:video-mock  # 视频页面分支的模拟适配器测试；非真机编码
npm run audit:privacy
npm run probe:video
```

更完整的证据、合成基准表、限制与发布前清单见 [docs/validation-report.md](docs/validation-report.md)。

## 已知限制与后续

- **短视频尚未真机验证**：已将 `VideoDecoder → 按时间段逐帧修复 → WebGL 渲染 → MediaRecorder → MediaContainer` 接入并通过 mock 适配器测试；自动时间范围按 1 秒采样估算并采用保守边界，你需要在界面里按实际起止秒确认/修改。模拟器不支持 MediaRecorder，当前无可用真机，真实解码像素格式、请求帧节奏、编码产物、原声合并、性能与取消清理仍需在 Android/iPhone 实测。在通过前，视频入口只在受支持真机开放。
- **修复不是神经网络模型**：当前为本地扩散补全，高纹理背景可能可见柔化/涂抹；尚未冻结盲评“可用级”通过率与性能门槛。
- **真机与真实相册待验证**：模拟器完成全部功能路径和失败分支；真实相册保存成功使用运行时 stub 验证，真机性能、发热、权限与相册元数据仍需实测。
- **诊断远端未配置**：白名单与开关已实现，但 `POLICY.diagnostics.endpoint` 为空，不发送。
- **4096px / 20MB 上限未压测**：目前验证过的合成示例最大约 1280×1353 级别。

## 项目结构

```text
.
├─ miniprogram/                 可运行的微信小程序
│  ├─ pages/index/              亮亮工作室：首页/确认/修复/结果/保存/失败/中断/完成
│  ├─ pages/records/            无画面处理记录
│  ├─ pages/settings/           隐私、能力范围、诊断开关
│  ├─ core/                     纯规则：策略、状态机、定时遮罩、时间推断、检测、扩散修复、摘要、诊断
│  ├─ services/                 画布、视频编解码/合轨适配、本地存储/清理、诊断运行时
│  ├─ experimental/video/       视频逐帧遮罩复用与尺寸规划（被 service 使用）
│  └─ assets/demo/              程序生成的示例与无水印对照 QA 图
├─ tests/                       55 个测试 + 程序生成的基准素材/真值 + 视频 mock 帧
├─ tools/                       基准生成/评估、模拟器 E2E、视频 mock 集成、隐私审计、视频能力探测
├─ evidence/                    测试记录、截图与结果图
├─ docs/                        验证报告、视频 PoC 交接、README 截图
├─ spec.md / plan.md / tasks.md 规格、实施计划、任务基线与执行状态快照
├─ package.json / package-lock.json
└─ project.config.json
```

## 许可

仓库尚未声明开源许可证；在没有许可证前默认保留所有权利。若要公开分发、商用或允许他人复制修改，请先补充合适的 LICENSE。
