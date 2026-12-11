# 模型库验证记录（2026-11-24）

本轮增加本地/飞书模型库、缩略图、搜索和格式/目录筛选、模型间切换，以及 STL/3MF 和 OBJ 配套材质支持。工作区原有的桌面功能修改予以保留，本轮未提交 Git、未生成安装包。

## 验证结果

- 类型检查通过，生产构建通过。
- Vitest：10 个测试文件通过，64 项通过，5 项跳过（需要外部 LDS 固定样本或 1 GiB 专项开关）。
- 本地服务测试：递归目录、资源关联、缓存持久化、文件更改检测、刷新、取消、路径边界、超限、缩略图格式和缓存清理。
- 飞书模拟测试：分页与递归目录、只下载选中模型、缓存复用与版本失效、子目录权限不足、下载大小保护、截断下载清理、未知文件拒绝、过期凭证重试、取消刷新保持旧目录。使用虚构凭证，没有访问真实企业数据。
- 使用独立构建窗口和测试配置进行桌面检查：显示 5 个模型；真实「财神爷.3mf」（约 1.1 MiB）与 `labubu.glb`（约 26.9 MiB）生成缩略图，测试 STL 与带 MTL 的 OBJ 生成缩略图；约 154.4 MiB OBJ 显示为需手动打开；3MF 完整视口显示和切换到红色 OBJ 材质已验证；搜索 `labubu` 后显示 1 个结果。
- 最后调整目录刷新来源和文件读取检查后，类型检查及两个模型库测试文件再次通过（14 项），`git diff --check` 通过。

飞书后台已创建「TraceField 模型库」，选定目录清单/下载两项权限，保存 1.0.0 版本草稿；用户选择暂不提交发布申请，未申请上线、未授权目标文件夹、未读取或保存真实 App Secret。现有目录中的 3MF 样本通过用户已登录的云盘页面手动下载，用于本地格式验证。飞书直连代码处于待实际授权联调状态。

截图和样本副本位于忽略目录 `.worktrees/model-library-validation`，不提交到仓库。

## 仍未验证

- 飞书企业应用发布与目录授权后，真实在线列目录、下载和渲染的完整流程。
- 所有 3MF 厂商扩展、3MF 非毫米装配样本、OBJ 所有纹理参数与完整贴图矩阵。
- 云库断网恢复、长时间使用、缓存达到 1 GiB 后的真实负载以及不同显卡和 macOS。
- 本轮新增格式和模型库的安装包验证。

## 文件范围

- `src/main/modelLibrary.ts`、`feishuClient.ts`、`feishuLibrary.ts`：本地索引、飞书读取和下载缓存。
- `src/main/index.ts`、`src/preload/index.ts`、`src/shared/desktop.ts`、`modelLibrary.ts`、`files.ts`、`src/renderer/index.html`：桌面接口、受限文件读取与格式登记。
- `src/renderer/src/ModelLibrary.vue`、`modelThumbnail.ts`、`App.vue`：模型库界面、缩略图队列及视口联动。
- `src/renderer/src/models.ts`、`threeMF.ts`、`objMaterials.ts`：STL/3MF 及 OBJ 材质加载。
- `tests/modelLibrary.test.ts`、`feishuLibrary.test.ts`、`files.test.ts`：目录、下载、错误和格式回归测试。
- `README.md`、本文：使用说明与验证边界。
