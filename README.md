# 基于面部多特征融合的 Web 端驾驶员疲劳检测系统

纯浏览器端运行的驾驶员疲劳检测系统。全部人脸关键点推理与疲劳评估均在本机浏览器内完成，采用**几何—语义双通道融合**方案，综合 PERCLOS（闭眼时间占比）、最长闭眼时长、眨眼频率、平均眨眼时长、哈欠频率、点头频率与头部偏离七类面部特征，实时输出 0–100 疲劳指数与四级分级预警。

- **在线体验**：<https://jaron-zheng.github.io/fatigue-detection-system/>
- **个人主页**：<https://antcentre.com>

> **本机计算，画面不上传。** 摄像头视频帧仅在浏览器内存中实时处理，不经过远端服务器、不写入磁盘、关闭页面即释放。MediaPipe WASM 运行时与人脸关键点模型已随 `web/vendor/` 本地化，支持完全离线运行；静态托管模式下镜像下载的模型均经同源 `web/vendor/inventory.json` 的 SHA-256 完整性校验。

---

## 核心特性

- **478 点面部地标与双通道特征提取**：基于 MediaPipe Face Landmarker（WebGL / WASM），实时提取 478 个 3D 关键点、52 项表情系数及 4×4 头部姿态矩阵，结合几何特征（EAR / MAR / 欧拉角）与语义系数降低误判。
- **5 秒个人基线校准**：检测开始前自动采集自然睁眼与正视姿态样本，按个人眼型动态生成闭眼与张口判定阈值；标定失败或跳过时平滑回退至通用阈值。
- **七类特征模糊加权融合**：通过隶属函数归一化、权重加权、EMA 低通滤波、趋势加速、安全兜底（危险闭眼直判重度）与滞回驻留防抖，输出稳定的 0–100 疲劳指数与四级预警（清醒 / 轻度 / 中度 / 重度）。
- **声光与语音分级提醒**：使用 Web Audio API 实时合成不同频率与节拍的蜂鸣音（零外部音频依赖），配合浏览器 SpeechSynthesis 语音提示与视觉边缘脉冲提醒。
- **简洁模式与专业模式切换**：
  - **简洁模式**：聚焦疲劳指数、核心中文指标卡、趋势曲线、检测记录以及报告结论与建议。
  - **专业模式**：展开 EAR / MAR / 头部姿态原始读数、疲劳指数构成明细、个人校准基准、算法参数实时滑块，以及四项离线分析工具。
- **内置演示模式**：无需摄像头即可完整体验从清醒到重度疲劳的检测、报警与报告生成流程。

---

## 快速开始

### 方式一：在线体验

直接访问 [在线页面](https://jaron-zheng.github.io/fatigue-detection-system/)，授权摄像头权限后即可开始检测。无摄像头时可在地址后附加参数直接进入演示模式：

- `?demo=1`：从清醒状态开始完整演示
- `?demo=mild`：从轻度疲劳阶段开始
- `?demo=moderate`：从中度疲劳阶段开始（快速触发重度预警）

### 方式二：本地一键启动（零安装）

**运行环境要求：**

- **Node.js 18 或更高版本**（仅使用内置模块，运行时零第三方依赖，**无需 `npm install`**）
- 支持 WebAssembly 与 WebGL 的现代浏览器（推荐最新版 Chrome / Edge）
- 摄像头（或使用内置演示模式）

**Windows 一键启动：**

双击仓库根目录的 `一键启动.bat`（或在 PowerShell 中运行 `.\一键启动.ps1`），脚本会自动校验 Node.js 环境、检查本地模型资源、启动本地静态服务器并打开浏览器。

**命令行启动：**

```bash
npm start          # 启动本地静态服务器并自动打开浏览器
npm run serve      # 仅启动本地静态服务器（默认 http://127.0.0.1:5180/）
```

> 请始终通过 `http://127.0.0.1` 或 HTTPS 访问，不要直接以 `file://` 打开 `web/index.html`（浏览器仅在安全上下文中开放摄像头权限与 ES Module / WASM 加载）。常见启动问题可查阅 [docs/启动故障排查.md](docs/启动故障排查.md)。

---

## 离线分析工具（专业模式 · 检测报告页）

| 工具 | 功能说明 |
| --- | --- |
| **参数敏感性分析** | 在多组候选参数下离线重算会话指标序列，识别结论稳定的参数平台区 |
| **权重消融实验** | 逐项剔除单个特征贡献，量化各特征对疲劳指数与判定结论的影响 |
| **离线复现（CSV 导入）** | 导入本系统导出的会话 CSV，使用相同融合算法离线重现完整判定结果 |
| **视频离线评测** | 导入本地录制视频并进行时间区间标注，按固定步长运行完整算法管线，输出混淆矩阵、灵敏度、特异度与响应延迟 |

---

## 数据流与目录结构

```text
摄像头视频帧
   ↓ FaceEngine（MediaPipe Face Landmarker · WebGL / WASM）
478 个 3D 关键点 + 52 项表情系数 + 4×4 头部姿态矩阵
   ↓ FeatureExtractor（几何 + 语义双通道）
EAR / MAR / Pitch, Yaw, Roll / 闭眼语义系数
   ↓ IndicatorEngine（滑动窗口 + 状态机 + 质量门控）
PERCLOS / 最长闭眼 / 眨眼频率与时长 / 哈欠 / 点头 / 头部偏离
   ↓ FusionEngine（隶属函数 + 加权融合 + EMA + 趋势加速 + 防抖分级）
0–100 疲劳指数 + 四级预警
   ↓
AlarmSystem / Dashboard / SessionRecorder
```

```text
一键启动.bat / .ps1          Windows 本地一键启动脚本
package.json                 项目脚本配置（运行时零依赖）
server/server.js             零依赖本地静态服务器（安全响应头、路径校验、Range 支持）

web/index.html               单页应用入口（概览 / 实时检测 / 检测报告）
web/css/                     样式系统（tokens → base → components → layout → motion）
web/js/app.js                应用入口与主循环编排（核心帧链路见 _tick）
web/js/config.js             集中参数配置与安全钳制
web/js/core/                 核心算法层：
  ├─ face-engine.js          MediaPipe 人脸关键点推理封装与模型校验
  ├─ features.js             单帧特征提取（EAR / MAR / 头部欧拉角 / 表情系数）
  ├─ calibration.js          5 秒个人睁眼与姿态基线标定
  ├─ quality.js              人脸取景与光照质量门控
  ├─ indicators.js           滑动窗口指标（PERCLOS / 眨眼 / 哈欠 / 点头 / 走神）
  ├─ fusion.js               模糊隶属度、加权融合、EMA 平滑与滞回分级
  ├─ alarm.js                Web Audio 蜂鸣合成、语音播报与分级冷却
  └─ analysis.js / evaluation.js / evaluator.js  敏感性、消融与视频离线评测
web/js/ui/                   视图与交互层（仪表盘、图表、叠加层、报告、设置、时间轴、导出）
web/js/util/                 数学、DOM 与环形缓冲工具
web/vendor/                  本地化 MediaPipe 模型、WASM 运行时与 SHA-256 校验清单
web/sw.js                    Service Worker（可选 PWA 离线缓存）

packager/                    Windows 安装包构建配置（SEA 启动器与 Inno Setup 脚本）
tools/                       启动、资源拉取、构建打包、部署与校验脚本
docs/                        参数配置与评测记录、启动故障排查与安装许可协议
```

> 完整的算法参数表、五轮调优历程及自动化/公开数据集评测汇总见 [docs/参数配置与评测记录.md](docs/参数配置与评测记录.md)。

---

## 隐私保护与数据导出

- **纯本地运算**：所有视频帧均在浏览器内存中逐帧处理并立即释放，无云端推理、不上传影像、不落盘。
- **本机摘要存储**：报告页「历史会话」仅在浏览器 `localStorage` 中保存最近 10 次会话的文字摘要，可随时一键清空。
- **多格式报告导出**：支持导出自包含 HTML 报告（可直接浏览或打印为 PDF）、完整 JSON 数据及带 UTF-8 BOM 的中文表头 CSV，导出文件均**不包含任何图像数据**。

---

## 校验、开发与打包

### 零安装质量校验

```bash
npm run check          # 静态检查（文件完整性、JS 语法、HTML id 唯一性、设计令牌、SW 预缓存指纹）
npm run test           # 核心算法、状态机与边界一致性回归测试
npm run verify         # 依次运行 check 与 test
npm run verify:full    # 完整质量门禁（静态检查 + 回归测试 + 临时服务器集成安全测试）
```

### 可选开发工具链

如需运行 JSDoc 类型检查、代码规范检查或格式化检查，可先执行 `npm install`（均为 `devDependencies`，不影响运行时）：

```bash
npm run typecheck      # tsc --noEmit（JSDoc 类型检查）
npm run lint           # ESLint 检查
npm run format:check   # Prettier 格式检查
```

### 可选 PWA 离线缓存

默认关闭 Service Worker，避免干扰本地开发热刷新：

- 访问 `/?pwa=1`：注册 Service Worker 并预缓存应用静态资源，支持离线打开与独立窗口安装；
- 访问 `/?pwa=0`：注销 Service Worker 并清空本地缓存。

修改 `web/` 下任意静态文件后，请执行 `node tools/gen-sw-precache.mjs` 更新预缓存清单与内容指纹。

### Windows 安装包构建（可选）

```bash
node tools/download-tools.cjs   # 下载 Node.js portable / Inno Setup / postject
npm run build:installer         # 构建 SEA 启动器并编译安装程序
```

---

## 开源许可

- 本项目源代码遵循 [MIT License](LICENSE) 开源协议；
- MediaPipe 模型与 Tasks-Vision 运行时遵循其原始许可协议（Apache-2.0）；
- 界面线性图标基于 Lucide Icons（MIT License）。
