# TraceField 0.1.3 验证记录

日期：2026-11-23。环境：Windows 11 x64、Intel Core i7-14700HX、28 个逻辑处理器、32 GiB 内存、Electron 42.11.18。版本沿用项目中的 0.1.3。

## 本轮功能

- 本地文件分块复制到磁盘快照；源码、全文搜索、区间解析和轨迹共享打开时的版本。检测原文件变化或缺失，并提供显式重新加载。
- 自动保存显示偏好和窗口位置，记录最近 10 个文件；支持清空记录、恢复默认显示设置。
- 文件信息标明完整预览、局部区间或抽样概览，显示行数、轨迹分类、坐标范围、路径长度和 S 功率范围。
- 导出视口 PNG、解析报告 TXT、会话诊断 JSON；取消保存时不写出文件。
- 按整条运动指令单步前后定位、输入行号跳转、恒 Z 加工层定位。区间外先定位源码，再按需加载轨迹。
- 同时生成 Windows 当前用户安装版和免安装 ZIP，版本信息取自实际运行程序。

## 验证结果

| 项目 | 结果 |
| --- | --- |
| TypeScript 检查与生产构建 | 通过 |
| 常规单元测试及 LDS 实际样本 | 52 项通过；包含 print(13)、print(15)、print(17)、仓库图像和 MD2 样本 |
| 单独启用的 1 GiB 解析测试 | 通过；与上项合计覆盖全部 53 项测试 |
| 最终打包程序的既有功能回归 | 通过：源码错误重试、覆盖原文件、搜索、分段、播放、GLB/OBJ/PLY/PCD、百万点云、圆点及点大小 |
| 最终打包程序的新功能测试 | 通过：12 次重复打开、单步及圆弧、行号、Z 层、文件变化/缺失、重新加载、PNG/TXT/JSON 导出、取消导出、偏好和窗口重启恢复、最近文件 |
| 导出图片与文件信息界面 | 已查看生成的截图，内容正常 |
| 安装与升级 | 独立测试标识/程序名：安装 0.1.2 → 升级 0.1.3 → 重复安装 → 卸载，通过；测试配置保留 |
| 安装测试清理 | 已确认测试程序、进程及测试卸载记录均已移除 |
| 代码差异格式检查 | `git diff --check` 通过 |

安装测试关闭了快捷方式创建，使用独立配置目录，避免影响日常使用的版本。发布配置启用桌面和开始菜单快捷方式；这些快捷方式的点击流程未单独实测。安装机制验证后，最终程序另完成桌面回归。

本轮测试修复了退出时配置尚未保存、加载完成后迟到的进度消息、跳转末行时布局变化导致滚动偏移，以及源码错误提示改变高度时不应触发自动跟随的问题。

## 大文件和持续使用

真实样本 `print(12).gcode` 为 **129,207,259 字节、6,941,275 行**。进入抽样概览首次约 **11.1 秒**；十分钟重复测试中加载用时中位数约 **11.6 秒**。最终专项复测首次约 11.2 秒。

合成样本为 **1,073,741,824 字节（1 GiB）、16,777,216 行**。最终专项复测概览约 **46.3 秒**，加载末尾完整区间约 **29.1 秒**。验证了第 8,192,001、12,345,678、16,777,200 行位于可见源码区，以及最后一行的内容和轨迹终点。末尾区间仍需要扫描此前指令以恢复状态，因此不是即时切换。

持续测试约 **615 秒，共 29 轮**，每轮重新加载真实样本、定位源码、加载局部区间、播放、暂停、旋转和缩放，无崩溃或源码告警。每轮加载并回收垃圾后，本测试实例各进程工作集之和约 **591～625 MiB**，首尾分别约 **599 / 608 MiB**，未见持续增长。1 GiB 加载后工作集之和约 580 MiB；各进程各自峰值之和约 1,724 MiB，后者不是同一时刻的独占内存。

十分钟测试后，最终源码跟随调整又经过实际桌面错误重试回归、1 GiB 末尾定位及三轮重复使用验证，并补查任意大行号的可见性。测试时同机有其他软件及构建任务，耗时用于本机参考，不是跨机器性能承诺。

这是合成 1 GiB 文件测试，**尚无真实 1 GiB 加工文件的验证结果**；也未做多天运行或跨显卡压力测试。本轮未在 macOS 实机测试，未进行 Windows 代码签名或 Apple 签名、公证。

原始记录与截图（生成产物，不纳入 Git）：

- `release/performance-20261123/results.json`：十分钟测试。
- `release/performance-final-20261123/results.json`：最终跟随调整后的末行与三轮回归。
- `release/large-navigation-20261123/results.json`：任意大行号可见性及末尾区间。
- `release/installer-validation-isolated/results.json`：安装、升级、卸载。
- `release/verification/file-info.png`、`exported-viewport.png`：界面及导出截图。

## 交付文件

目录：`release/TraceField-0.1.3-win-x64-20261123/`

| 文件 | SHA-256 |
| --- | --- |
| `TraceField-0.1.3-Setup-x64.exe` | `E9EFE2BD955EF2E98B99F58E1FBA314CC08E060BF85F53A032FAD622C65DD08F` |
| `TraceField-0.1.3-win.zip` | `10CFE8D194E7ED6D11679377ACBEC4227B91CC67B02E62F141922D2832C7B510` |

## 本轮修改文件及目的

| 文件 | 目的 |
| --- | --- |
| `src/main/index.ts`、`src/main/settings.ts`、`src/main/sourceFiles.ts` | 桌面接口、磁盘快照、原文件检测、设置、窗口、最近文件及导出 |
| `src/preload/index.ts`、`src/shared/desktop.ts`、`src/renderer/src/env.d.ts` | 有类型的桌面接口和事件桥接 |
| `src/shared/files.ts`、`src/shared/sourceReader.ts` | 磁盘快照描述与源码读取兼容 |
| `src/shared/pathNavigation.ts` | 指令级单步、路径统计及离散 Z 层索引 |
| `src/renderer/src/App.vue` | 导航、新功能接入、原文件提示、加载状态及源码定位修复 |
| `src/renderer/src/DesktopTools.vue`、`src/renderer/src/useDesktop.ts`、`src/renderer/src/style.css` | 最近文件、工具对话框、信息/偏好/版本界面和设置保存 |
| `src/renderer/src/viewport.ts` | 导出当前 WebGL 视口 PNG |
| `package.json`、`package-lock.json` | Windows 安装器配置及版本元数据同步 |
| `tests/desktopServices.test.ts`、`tests/pathNavigation.test.ts`、`tests/packageConfig.test.ts` | 文件一致性、取消与配置保存、单步/Z 层及打包回归 |
| `tests/electronHarness.mjs`、`tests/desktop-features.mjs`、`tests/desktop-smoke.mjs` | 独立桌面测试、持久化、导出与既有功能回归 |
| `tests/performance.mjs`、`tests/installer-smoke.mjs` | 大文件/持续使用与隔离安装升级验证 |
| `README.md`、本文 | 使用方式、交付说明和验证范围 |

本轮未提交或推送 Git。可在项目目录使用 `git diff` 查看已跟踪文件差异；新文件可通过审阅面板打开，或以 `git diff --no-index -- /dev/null 文件路径` 查看。
