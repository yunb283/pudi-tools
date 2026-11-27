# 布丁工具箱（pudi-tools）

一个基于 **Tauri 2 + 原生 HTML / CSS / JavaScript** 的 Windows 桌面工具集合，把贴图处理、图片 / 音视频转换、PDF 导出和几个日常小工具收进同一个窗口。前端不依赖框架，文件处理基本都在本机完成，不上传素材；只有「视频下载」与「yt-dlp 自检更新」需要联网。「磁盘监测」是唯一的例外：它由独立的 Vite + React + TypeScript 子应用构建后嵌入，但共用同一套主题变量与页签机制。

版本号由 `scripts/bump-version.mjs` 统一维护（每次构建自动 +1），以 `package.json` 为准。自绘标题栏、深色 / 浅色主题、窗口置顶、页签显示与排序均可自定义，偏好保存在 `localStorage`。同一时间只运行一个工具箱进程，重复启动会恢复并聚焦已有窗口；磁盘计划扫描会交由现有进程执行。

点击左上角应用图标可展开菜单，选择「关于」查看软件图标、名称及当前程序的实际版本号。

## 功能一览

共 21 个页签，全部可用。

### 贴图与图像

| 工具 | 说明 |
| --- | --- |
| 序列图分割 | 按行列切分 sprite sheet，带逐帧预览 / 播放 / 帧率设置，导出 PNG、TGA |
| 序列图合并 | 多帧合成为图集，支持每帧旋转 90°、显示边界、输出尺寸与格式（PNG / TGA / JPG） |
| 图片格式转换 | 导出 PNG、JPEG、WEBP、TGA，支持缩放尺寸、JPEG 透明底色和批量重试 / 取消。可导入 PNG、JPEG、BMP、GIF、WEBP、TGA、TIFF、HDR / RGBE、DDS、OpenEXR、PNM 系列、HEIC / HEIF |
| 贴图转法线 | 可选高度通道、DirectX / OpenGL、模糊、强度、反转、高度范围、环绕采样和透明处理，带可旋转打光预览 |
| 无缝贴图 | 双向 / 单向多尺度融合，原图与结果同步平铺、半幅偏移、颜色和透明度接缝热图、框选保护或局部融合 |
| **科幻纹理生成** | 内置 JSPlacement 网页版（全中文界面、工具箱同款左右两栏）：经典版 / 精灵 2 / 柔面 / 走线 / 点阵五种程序化生成器，可调迭代、无缝、旋转、翻转、混合模式与四套精灵素材，支持渐变着色与中文数字指南；顶栏可选 512 / 1024 / 2048 / 4096 / 8192 生成尺寸（默认 1024），一键导出当前预览的高度图或着色图，也可分别导出法线图 PNG |
| Flowmap 绘制 | RG 流向笔刷、固定角度与吸管、矩形和套索局部编辑、3×3 平铺绘制与接缝检查、WebGL 流动预览、可编辑工程、PNG / TGA 与引擎预设导出 |
| 制作 GIF | 图片序列或视频片段转 GIF，可选时间区间、画面裁剪、帧率、缩放、循环次数、颜色数与调色板质量 |
| GIF 动画预览 | 逐帧查看与播放，调速、抽帧、裁剪、导出整段 GIF 或当前帧 PNG |

> **科幻纹理生成**这一页把 [JSPlacementWeb](https://github.com/satelllte/JSPlacementWeb/)（JSPlacement 桌面版的社区网页移植）整套放进了独立 iframe：原应用几十个全局变量挂在 `window` 上，隔离后才不会和工具箱其它页打架。素材、jQuery、预设清单全部随仓库放在 `src/jsplacement/`，**离线可用、不联网**；原代码里的 Electron / Node 调用由 `compat.js` 顶上，导出则经宿主 `write_file` 通道落盘（先在页签顶栏设置「输出目录」，未设置时每次弹目录选择框）。
>
> 界面已整体重做：`embed.css` 直接复用工具箱的 `styles.css`（同一套主题变量、按钮、面板、表单控件，深 / 浅色自动跟随），`embed.js` 在每次加载页面片段后把原本写死 1280 × 800 的绝对定位 DOM 重排成**左侧参数面板 / 右侧预览面板**。生成器切换、尺寸、导出、输出目录、重新载入、设置、使用指南统一放在工具箱自己的顶栏（同一行，采用紧凑尺寸），iframe 里没有第二行工具条；顶栏按钮通过 `postMessage` 驱动 iframe 导航并回传高亮状态。「导出」按钮会把**当前预览**的那张画布（显示高度图就导出高度图，显示渐变着色图就导出着色图）送进保存通道，未生成贴图时会给出提示。全部界面文字、预设名与 8 篇数字指南均已中文化；画布按预览区短边等比缩放，不再需要整体缩放。
>
> 生成器统一按 8192 × 8192 的构图坐标绘制，画布按所选尺寸分配像素。小尺寸保留完整图案和细节密度，细线和小图案会更柔和。默认 1024 × 1024，切换尺寸后需重新点「生成」。原版依赖 `~/JSplacement/CustomSprites` 的自定义精灵在离线版里不可用，对应选项已隐藏。JSPlacement 原作版权归 [Windmill](https://windmillart.net/) 所有，网页移植版未附带明确开源许可证，若要把本工具箱对外分发，请先自行确认授权。

### 音视频与文档

| 工具 | 说明 |
| --- | --- |
| 视频格式转换 | 调用内置 FFmpeg，单张 / 批量；容器（MP4 / WebM / MKV / AVI / MOV / FLV / TS）、H.264 / H.265 / VP9 / AV1、CRF、编码预设、分辨率、帧率、码率、画面裁剪 |
| 音频格式转换 | 单张 / 批量，也能从视频提取音轨；MP3 / WAV / FLAC / AAC / M4A / OGG / Opus，可调比特率、采样率、声道与截取区间 |
| 视频下载 | 内置 yt-dlp 解析上千个站点，列出可用格式 / 分辨率 / 编码，支持合集批量、进度显示与 yt-dlp 自检更新；链接框左键弹出历史记录（可选回填 / 删除 / 清空），右键可复制、剪切、粘贴与全选 |
| PDF 转图片 | 基于内置 pdf.js 渲染，PNG / JPEG、96 ~ 600 DPI、全部页或当前页，默认导出到 PDF 同级的同名文件夹 |
| Word 转图片 | DOC / DOCX 分页预览，当前页或全部页导出 PNG / JPEG / PDF。Windows 桌面版调用本机 Microsoft Word，未安装时可用 LibreOffice |

### 3D 模型

| 工具 | 说明 |
| --- | --- |
| **模型预览** | 默认用布丁看图的流畅预览打开 GLB / glTF、OBJ + MTL、FBX、STL、PLY、DAE、3MF、3DS、AMF，支持实体 / 线框叠加、UV 展开与 PNG / TGA 导出、指定贴图、正交 / 透视视图和动画逐帧。WebGL 材质检查模式保留原始贴图、9 个检查通道和包围盒，并支持 VRML、VOX、PCD / XYZ、USD / USDA / USDC / USDZ、KMZ、LWO、MD2、GCode、VTK。两种模式都支持标准视角和截图 |

> 基于随仓库 vendor 的 three.js 0.180.0（MIT），离线可用；`.blend` / `.max` / `.ma` / `.mb` 等内部格式请先导出 glTF。Albedo 项目专有的 NIF 读取器与自研 USDC 解码器不在其中。

### 桌面小工具

| 工具 | 说明 |
| --- | --- |
| 翻页时钟 | 扁平 / 立体 / 数字时钟三种风格，12 / 24 小时制，缩放与全屏 |
| 电脑配置 | 基础档读注册表与系统 API（毫秒级），详细档额外查 WMI（内存条、磁盘、显卡驱动、主板 / BIOS、网卡等），支持一键复制 |
| 自动关机 | 倒计时或定点时刻执行关机 / 重启，最后 60 秒强提醒、关窗拦截、到点 15 秒缓冲可中止 |
| 批量重命名 | 多规则叠加（替换 / 删除 / 序号 / 模板 / 添加 / 大小写 / 文本转换 / 扩展名）、实时预览、导入与拖拽、执行 / 撤销 / 重做、预设保存 |
| 磁盘监测 | 仅扫描统计 C 盘：首页 C 盘使用率 + 醒目「立即扫描」入口 + 文件夹占用空间排行 + 历史趋势，另有扫描进度与取消、快照管理、两次对比目录树、每日 / 每周计划任务、历史清理（详见下方专章） |
| 笔记 | 左侧真实文件夹目录（文件夹右键支持新建笔记 / 子文件夹、重命名、打开和删除到回收站；Ctrl 点击多选，Shift 点击连续选择，多选右键仅保留批量移动和删除，也可拖动归类；拖到目录空白处或根目录笔记行可移回根目录），右侧 Markdown 编辑 / 分栏 / 实时预览，每次启动默认打开预览视图，普通正文回车只换一行；预览区域可直接输入、回车、修改格式、编辑表格和勾选待办，同步回写 MD 并自动保存，按住 Ctrl 点击链接可打开；支持字号设置和可拖动分隔条；每篇笔记独立保存为 UTF-8 `.md` 文件，支持新建文件夹、搜索文件名、收藏、最近修改、导入 / 拖入 MD、导出及在资源管理器中选中文件。顶部采用紧凑标题栏，不显示路径面包屑；左侧底部仅保留保存说明，右侧提供「更改位置」。默认笔记库位于「文档 / 布丁笔记」，可更换位置；停止输入 700ms 自动保存，Ctrl+S 立即保存。外部文件发生变更时停止覆盖，可重新载入或另存为；未保存草稿可在下次打开时恢复；前台每 1.6 秒同步本地新增、修改和删除，外部修改与未保存编辑冲突时保留编辑内容。支持文件选择或 Ctrl+V 粘贴图片，附件独立保存在笔记库的 `attachments/` 中（目录中隐藏），缩放按钮仅在图片悬停或键盘聚焦时显示，拖动图片右下角可调整显示宽度并写回 MD，点击图片弹窗查看，超出窗口的大图自动适配，小图保持原尺寸；直接滚轮以鼠标位置为中心缩放（也支持 Ctrl + 滚轮），左键拖动平移，支持适应窗口 / 100% 切换，背景虚化；格式工具条支持插入 Markdown 分割线。预览和回写依赖 Marked + DOMPurify + Turndown（随包离线），远程图片显示占位文字。浏览器预览模式仅暂存浏览器草稿，可导入与导出 MD，不提供资源管理器操作 |

> 标题栏的「工具列表」按钮可以勾选要显示的页签，并支持拖动自定义顺序、按名称、按最近使用排序。

## 快速开始

### 环境要求

- Windows 10 / 11（打包目标为 NSIS，系统信息、电源操作走 Windows API）
- Node.js **20.11+**（脚本用到 `import.meta.dirname`；已在 Node 22 验证）
- Rust 稳定版 **1.90+**（`Cargo.toml` 使用 edition 2024）与 MSVC 生成工具
- WebView2 Runtime（Windows 11 一般已内置）
- PowerShell 与联网环境：首次构建要下载 FFmpeg 和 yt-dlp

### 安装与运行

```bash
npm install
npm run dev          # tauri dev，调试运行桌面窗口
```

只想看前端界面、不启动 Tauri，可以用内置的零依赖静态服务器：

```bash
node serve.js              # 默认 http://localhost:8080
node serve.js 8123         # 指定端口
```

浏览器预览模式下，`platform.js` 会自动退回 `<input type="file">`、Blob URL 和浏览器下载。**依赖 Rust 后端的页（视频 / 音频转换、视频下载、Word 转图片、电脑配置、自动关机）在此模式下不可用**，导出也会退化为浏览器下载而非写入原目录。

## 构建与发版

```bash
npm run build        # 正式构建，产出 NSIS 安装包
```

`npm run build` = `node scripts/prepare-build.mjs && tauri build`，**每次执行会自动把修订号 +1**，并同步到 `package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 五处，同时准备好外部依赖。不想改版本号时请留意这一点。

版本号也可以单独管理：

```bash
npm run bump                              # 0.1.26 -> 0.1.27
npm run version:minor                     # 0.1.26 -> 0.2.0
npm run version:major                     # 0.1.26 -> 1.0.0
node scripts/bump-version.mjs --set 1.2.3
node scripts/bump-version.mjs --dry-run   # 只看结果，不落盘
```

需要免安装的绿色版，直接双击根目录的 `build-portable.cmd`：它会下载 FFmpeg、编译 release（不打安装包）、把 `ffmpeg.exe` 复制到 exe 同级目录并清理 `.pdb`。产物在 `src-tauri/target/release/`，`布丁工具箱.exe` 与 `ffmpeg.exe` 需放在同一目录。

> 便携版脚本只复制了 `ffmpeg.exe`，没有复制 `yt-dlp.exe`；如需使用「视频下载」，请手动把 `src-tauri/resources/yt-dlp.exe` 也放到 exe 同级目录。

### 外部依赖

`ffmpeg.exe`、`yt-dlp.exe` 体积较大，**不入库**（见 `.gitignore`），由 `scripts/download-deps.ps1` 在构建前自动准备：

- FFmpeg：gyan.dev 的 `ffmpeg-release-essentials.zip`，解压取 `ffmpeg.exe`
- yt-dlp：GitHub Releases 的 `yt-dlp.exe`

下载到 `src-tauri/resources/`，已存在且大小正常时会跳过。视频元数据通过 `ffmpeg -i` 解析，**不需要额外的 ffprobe.exe**。PDF 渲染用的 pdf.js 已随仓库放在 `src/vendor/pdfjs/`。

要更新项目内置的 yt-dlp，运行 `powershell -ExecutionPolicy Bypass -File scripts/download-ytdlp.ps1 -Update`，脚本会下载官方最新稳定版，校验 SHA256 和版本号后替换旧文件，再构建即可把新版打入安装包。

## 目录结构

```
src/                  前端：index.html、styles.css、js/（各页逻辑与解码器）、vendor/pdfjs + vendor/three、assets/
src/diskmon/          磁盘监测子应用的构建产物：app.js、style.css（由 Vite 生成）
diskmon-ui/          磁盘监测源码：Vite + React 18 + TypeScript（src/ 组件、scripts/gen-style.mjs 样式抽取）
src-tauri/            Rust 后端：lib.rs（文件 / FFmpeg / yt-dlp 命令）、system.rs（系统信息、电源）、diskmon/（扫描 / 汇总 / SQLite / 对比）、icons/
scripts/              版本号递增、外部依赖下载、构建前准备（含子应用构建）
assets/               应用图标与参考素材
test/                 各格式解码与算法的验证脚本、样本文件
serve.js              纯前端预览用的静态服务器
build-portable.cmd    便携版打包脚本
```

## 实现要点

- 无前端框架：ES Modules + Canvas / WebGL / Web Worker；TGA、TIFF、DDS、EXR、HDR、PNM、GIF 等格式由 `src/js/` 下的自写解码器处理，HEIC / HEIF 交给 Rust 的 `zune-heic`。
- `src/js/platform.js` 是前后端的唯一适配层：Tauri 下走 `invoke` 与 asset 协议，浏览器下走 File / Blob，保存同名冲突、序列帧自动补全等逻辑都收在这里。
- Rust 侧提供文件读写、列表、目录创建、HEIC 解码、FFmpeg 转码、yt-dlp 下载与更新、系统信息与电源操作；大块二进制走原始字节 IPC，避免 base64 开销。
- 「模型预览」从 `src/js/model-preview/` 按需加载布丁看图的网格解析和渲染器。流畅模式限制每帧显示面数，大网格交互时降低分辨率。原始贴图和 PBR 检查使用通过 importmap 映射到本地的 three.js。两种模式均离线运行。
- 模型用外层 pivot 居中缩放（不改动 FBX 等格式自带的单位与旋转），地面网格按模型尺寸自适应；贴图缺失 / 加载失败时剔除空贴图并回退到材质本色，避免模型整只变黑；老式 Phong / Lambert 材质在金属度 / 粗糙度通道显示占位灰并在状态栏提示。
- 页签显隐 / 排序、主题、置顶等偏好全部存在 `localStorage`，不写配置文件。
- 「磁盘监测」的 React 子应用被构建成固定文件名的 `src/diskmon/app.js` + `style.css`，由主 `index.html` 直接引用；样式选择器全部作用域化到 `#page-diskmon`，不污染其它页签。改子应用后执行 `npm run build:diskmon`，`npm run build` 也会在打包前自动重建。
- `main.js` 整窗屏蔽了 WebView2 的原生右键菜单；「视频下载」链接框自行实现右键复制 / 剪切 / 粘贴 / 全选与左键历史菜单。解析过的链接连同视频标题存在 `localStorage`（`pudi.dl.urlHistory.v1`，最多 30 条，去重、最近优先）。

## 已知限制

- 面向 Windows 开发；其他平台没有做完整适配与打包验证。
- 高位深图（HDR / EXR 等）导出 PNG / JPEG / WEBP / TGA 时会量化为 8 位。
- 「制作 GIF」读取视频依赖 WebView2 的 Media Foundation 解码能力，H.264 / VP9 通常可用，MKV / AVI / WMV 多数不行。
- 自动关机的计时只在软件内维持，程序退出后计划即失效，到点不会关机。
- 视频下载能否成功取决于目标站点与网络环境；yt-dlp 可在应用内检查并更新。
- 3D 预览只做检查与展示，不含编辑、重拓扑与烘焙；CAD / BIM 格式（STEP / IGES / IFC）暂未接入。
- 磁盘监测 v1 只扫描 C 盘，不提供其它磁盘 / 自选目录；目录树按需懒加载，超大快照的首次对比需要一次性读入两批条目。

## 磁盘空间变化监测（仅 C 盘）

监测目标固定为 `C:\`，界面没有目录选择器。Rust 后端负责扫描与落库，React 子应用负责展示。

### 数据流

1. `jwalk` 在后台线程并行遍历（`follow_links(false)`、只取 `symlink_metadata`），符号链接 / Junction 跳过并计数；进度通过 `diskmon://progress` 事件推送，`AtomicBool` 支持取消。
2. 条目按**深度降序**做后序汇总：`size_bytes = own_bytes + 各子节点 size_bytes`，每个文件只在直接父目录计入一次；缺失的祖先目录会被补建，根值恒等于所有可访问文件之和。
3. 每 2,000 条一个事务写入 SQLite（WAL）；取消时清空半成品数据，快照标为 `cancelled`。
4. 两次快照按规范化路径做全外连接，标记新增 / 删除 / 变大 / 变小，支持按增长大小、增长百分比、当前体积排序；Top-N 结果补齐祖先链并按树的前序输出，展开目录时再按需拉取子节点。
5. 首页先展示本地保存的上次扫描摘要，再后台读取 SQLite 的最新快照、目录占用和历史趋势。变化排行首次计算后按快照 ID 缓存，扫描完成或快照被删除时刷新。目录占用排行取最新可用快照中最大的 12 个目录，占比以该快照统计到的可访问文件总量为分母。

### 表结构

`snapshots`（状态 / 时间 / 总量 / 各类计数 / 卷容量）、`entries`（递归大小、直属大小、父路径等元数据）、`scan_errors`（权限不足 / 文件消失 / I/O）、`folder_rankings`（目录占用）、`overview_rankings`（两次快照的变化排行）、`settings`（最大数量、自动清理）、`schedules`（每日 / 每周配置）。删除快照时级联清理数据库内关联记录。

### 安全与结论口径

- 不打开、不读取、不上传文件内容；不跟随符号链接 / Junction。
- 权限不足或文件消失时，快照标为 `partial`。涉及不完整快照的对比会显示警示并隐藏增长百分比。取消或失败的快照不参与对比及趋势。
- 自动扫描注册到 Windows 任务计划程序：到点以 `--diskmon-silent-scan` 拉起本程序，扫描写库后立刻退出，主程序无需常驻。

### 构建与验证

- `npm run build:diskmon`：类型检查 + Vite 构建（产物落在 `src/diskmon/`）；`npm run build` 会在打包前自动重建。
- `npm --prefix diskmon-ui run gen:style`：设计稿样式变更后重新抽取组件 CSS。
- `cd src-tauri && cargo test --lib`：26 个单测，覆盖嵌套目录汇总（含 10 万小文件）、缺失祖先补齐、五种变化状态、三种排序、Top-N 祖先链、文件夹占用排行的递归大小与重解析点排除、级联删除 / 清理，以及「建树 → 汇总 → 写库 → 读回 → 对比」的端到端一致性。

> 浏览器直接用 `node serve.js` 预览时 `window.__TAURI__` 不存在，页面会显示明确标注的演示数据；扫描、写库、删除、计划任务、资源管理器定位等按钮全部禁用，只有桌面端才执行真实操作。

### 应用图标

Windows 图标由现有 1024px 品牌源图生成，ICO 包含 16～256px 共 11 档原生尺寸；窗口默认图标使用 1024px PNG。修改源图后可运行 `python scripts/generate-app-icons.py`（需要 Pillow），`build.rs` 会在图标变化后重新嵌入 exe 资源。
