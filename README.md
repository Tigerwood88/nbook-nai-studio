# NovelAI 文生图工作室 (`nai.studio`)

面向 [NeuroBook](https://github.com/notnotype/neuro-book) 的 NovelAI 文生图工作室插件（公开纯净版，不含任何预置密钥、私人画师串或个人角色库）。

- **插件 ID**：`nai.studio`
- **当前版本**：`0.4.2`
- **兼容 NeuroBook**：`^0.21.2`

## v0.4.2 更新

适配 NeuroBook 0.21.2。Agent 工具使用新版调用上下文，图片预览改用新版对话框，支持原图查看、下载和复制提示词。

## 主要功能

- **多套配置预设**：独立管理模型、画幅、采样参数（Steps / CFG / Rescale / Sampler / Noise / UC Preset / Variety+）、画师串与全局负面词。
- **V4 / V4.5 / V5 多角色独立槽位（`char_captions`）**：角色库 + 服装预设 + 交互式 2D 站位舞台与 5×5 宫格 / XY 坐标微调，防止多角色串色。
- **批量抽卡与可靠请求**：支持 1~4 张连抽与底部缩略条挑选、生成中随时取消、429/5xx 自动退避重试、API 连通性测试与 Anlas 余额查询。
- **本地 14 万条 Danbooru 词库**：支持英文前缀、首字母缩写、中文反查、别名一键修正，以及 NAI V4 `source#`/`target#`/`mutual#` 与 A1111 权重一键转换。
- **完整历史与作品工作流**：历史缩略图与大图灯箱预览、完整参数一键还原、自动清理缓存、一键写入作品 `插图/` 目录并插入到任意 Markdown 文件（末尾或一级标题正下方）。
- **Agent 原生集成**：向 NeuroBook Agent 提供 `nai_list_presets`、`nai_save_character`、`nai_generate` 三个工具，与侧栏面板实时同步。

## 运行位置、网络与文件说明

- **运行位置**：`server`（API 调用、本地词库检索、配置与历史存储、Agent 工具）、`project`（写入作品 `插图/` 与更新 Markdown 文件）、`browser`（侧栏文生图工作台视图）。
- **文件读写**：通过 NeuroBook 宿主文件接口（`@notnotype/nb-plugin-sdk/files`）写入当前作品的 `插图/` 目录与用户选定的 Markdown 文件，图片缓存保存在 `user://nai-studio-cache`；API Key、预设与历史记录保存在插件用户层私有存储中（不包含在作品目录内）。
- **网络访问**：仅在用户主动触发「生成图片」「测试连接 / 查询余额」或「在线校验 Tag」时，向用户自行填写的 NovelAI 接口地址（默认官方地址 `https://image.novelai.net/ai/generate-image`）或 Danbooru 校验接口发起请求；不收集任何遥测数据，也不预置任何 API Key。

## 安装方式

### 方式一：通过 GitHub 直接安装（推荐）

在 NeuroBook 中进入 **设置 → 插件 → 安装…**，输入仓库地址 `Tigerwood88/nbook-nai-studio`，确认后重启 NeuroBook 即可；或使用命令行：

```sh
nbook plugin install Tigerwood88/nbook-nai-studio
```

### 方式二：安装 Release 插件包

从本仓库的 [Releases](https://github.com/Tigerwood88/nbook-nai-studio/releases) 页面下载 `nai.studio-0.4.2.nbook.zip`，在 NeuroBook **设置 → 插件 → 安装…** 中填入该 `.nbook.zip` 文件的本地路径并重启。

## 首次配置

1. 切换到面板的 **「预设与密钥」** 页，填写 NovelAI API Key（`pst-...`）及调用地址（默认 `https://image.novelai.net/ai/generate-image`）。
2. 点击 **「测试连接 / 查询 Anlas 余额」** 验证可用性后点击保存。
3. 根据你的作品自由添加画师串、全局负面词与角色/服装预设。

## 开发与发版

```sh
bun install --frozen-lockfile
bun run typecheck   # vue-tsc --noEmit 类型检查
bun run build       # 构建到 dist/
bun run pack        # 打包到 release/（生成 .nbook.zip 与 nbook-plugin.json）
```

推送与 `package.json` 版本一致的标签（如 `v0.4.2`）后，`.github/workflows/release.yml` 会自动构建、打包并将 `nai.studio-0.4.2.nbook.zip` 与 `nbook-plugin.json` 上传到对应的 GitHub Release。

### 本地构建说明

使用 Bun 1.4.4 或更高版本。随源码提供的插件 SDK 由 NeuroBook 官方 [v0.21.2](https://github.com/notnotype/neuro-book/tree/v0.21.2/packages/neuro-book/plugin-sdk) 的 `build:sdk` 命令构建，许可与第三方声明在压缩包内。Agent 工具已按新版接口传递完整调用上下文。
