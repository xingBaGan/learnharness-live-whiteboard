# Live Whiteboard (实时 AI 黑板)

LearnHarness **Plugin API v1** 社区插件（要求 `LearnHarness >= 0.9.3`，协议 `MITNC-1.1`）：为数学与物理学习提供基于 Excalidraw 的实时逐步板书、参数化几何/受力/函数图像、本地纯矢量 MathJax LaTeX 公式渲染，以及系统语音与 `live2d-companion` 可选联动旁白。

A **Plugin API v1** community plugin for LearnHarness (`>= 0.9.3`, `MITNC-1.1`) featuring an Excalidraw-powered real-time step-by-step math/physics chalkboard, deterministic parametric widgets, backend vector MathJax LaTeX rendering, built-in system voice narration, and an optional `live2d-companion` v1.1.0 lip-sync bridge.

---

## 核心特性 / Highlights

- **双模式联动（Mode A + Mode B）**
  - **Mode A（原生老师联动）**：为 `teacher` 与 `practice` 注入 `whiteboard_present_steps` / `whiteboard_annotate` / `whiteboard_read_state` / `whiteboard_clear`，遇到多步公式推导、函数图像、斜面受力分析或几何证明时主动在右侧展开黑板。
  - **Mode B（独立极速流式精讲）**：通过 `ctx.inference.stream()`（Antigravity ACP 自动走 `ctx.agents`）逐行流式输出 NDJSON 板书步骤；支持聊天消息 **「板书精讲」**（后端反查原始 Markdown 保留完整 LaTeX）、划选 **「黑板展开」** 与板内追问/打断。
- **三层数学/物理板书 DSL**：
  - Tier 1：`frame` / `heading` / `note` / `formula`（支持 `dependsOn` 因果连线高亮与 `tag`/`reason`）/ `card` / `connect` / `highlight` / `erase` / `morph`。
  - Tier 2 确定性模板：`animate_fig`（Manim 风格刚体平移/旋转/淡入淡出几何证明动画，含起始虚线残影与滑动轨迹箭头）、`plot_2d`（安全表达式求值、间断点切分、交点二分求解、切线与定积分着色）、`physics_fbd`（等比例斜面/水平受力分解与标签避让）、`geometry_fig`（等比例几何顶点、直角符号、多边形着色与矢量）。
  - Tier 3：`line` / `rect` / `ellipse` / `text` 局部坐标逃生舱。
- **视频级互动进度条**：支持拖动任意时刻实时回放/预览、章节刻度悬停提示、`0.75x–1.5x` 倍速切换、空格键播放/暂停，以及可开关的同步字幕栏。
- **物理黑板调色板（无 CSS 反色畸变）**：始终保持 Excalidraw `theme="light"`，手动管理 **深炭绿黑板 (`#162620`)** / **浅色学术白板 (`#faf9f5`)** / **跟随系统** 三档切换；切换时保留公式 `fileId` 主题后缀并刷新缓存。
- **语音与可选 Live2D 联动**：
  - 默认内置零依赖系统语音（macOS `/usr/bin/say` 16kHz 单声道 WAV；跨平台自动降级浏览器 `speechSynthesis` 短句队列）。
  - 当安装并启用 `live2d-companion >= 1.1.0` 时，自动探测 `window.__lhLive2dBridge` 获取语音互斥锁、60fps 口型驱动与表情联动，避免双语音撞车。
- **CRDT 持久化与红笔批改**：标准 `.excalidraw` 场景 + `.steps.json` 步骤元数据保存在插件 `dataDirectory` 下，清板前自动归档 `history/<chatId>/` 快照；学生手绘红笔通过提交拦截器附带 1 行可读提示，并对纯文本模型自动降级跳过图片附件。

## 快捷键 / Shortcut

- `Alt+W`：在学习或练习会话中打开/切换 **Live Whiteboard**（避开 `live2d-companion` 的 `Alt+C`）。
- 顶栏 **「黑板」** 按钮：一键展开右侧停靠分栏或全屏切换。
- 画布内按 `Escape` 会被黑板吸收，不会误关宿主右侧分栏。

## 本地构建与安装 / Local Build & Install

```bash
# 1. 生成 LearnHarness Plugin API v1 类型（默认读取 ../../learnharness）
npm run sdk

# 2. 类型检查、测试与构建
npm run typecheck && npm test && npm run build

# 3. 安装到本地 LearnHarness 插件目录
npm run install:local -- "/path/to/learnharness/data/plugins"
```

重启 LearnHarness 后，在 **Settings → Community plugins** 中刷新并启用 **Live Whiteboard**。如需伴学角色口型联动，请同时安装并启用 **Live2D Companion v1.1.0+**。

## 许可证 / License

`MITNC-1.1`（`LicenseRef-MITNC-1.1`），详见 [LICENSE](LICENSE)。
