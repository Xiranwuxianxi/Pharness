# Pharness

本地运行的个人工作台。管理目录项目、任务与历史对话，按需连接本机助手和模型 API，把值得保存的内容整理进自己的 Obsidian 知识库。

## 启动

单独使用浏览器版需要 Node.js 24 或更高版本，运行 npm start。只监听 127.0.0.1 的随机端口。完整桌面版使用 Rust 与 Tauri 2，准备平台构建依赖后运行 npm run desktop。Windows 开发机已有桌面程序时，可以从 src-tauri/target/debug/ 启动 pharness.exe。该文件依赖同目录的 runtime、apps 和 vendor 资源，请保留它们。

| 入口 | 使用方式 |
| --- | --- |
| 项目空间 | 添加本机目录，按项目隔离待办、进行中和已完成任务。添加目录不会自动读取仓库内容。 |
| 历史对话 | 新建、保存、检索正文、分支、重命名、置顶、归档或导出 Markdown / JSON。草稿单独保存。 |
| 模型路由 | 桌面版导入一次兼容 /models 和 /chat/completions 的地址与 Key，连接和发现的模型保存在本机，重启后直接用于自动路由。可刷新列表、手动添加、停用或删除模型，支持多个服务商。Key 失效（401/403）时连接标记为过期并停止使用，模型下架时自动移出列表。按任务分级自动选模，检查上次请求的用量与耗时。 |
| 本机助手 | 运行 npm run agents 查看发现的入口。桌面端按次确认发送，助手可能联网、消耗额度并按自身权限操作。请使用可信程序。 |
| 个人知识库 | 从消息点击“收藏到知识库”，或新建摘录、粘贴图片。核对文字、分类和来源，填写核验依据再写入。 |
| 共享记忆 | 选择本地 AgentsMemory 根目录，只读查找用户文档及活跃任务，随时断开。 |

## 数据和隐私

数据库默认保存在当前账户的应用数据目录下 Pharness/projects.sqlite。Windows 使用 LOCALAPPDATA，macOS 使用 Library/Application Support，Linux 使用 XDG_DATA_HOME 或 ~/.local/share。数据库、个人笔记和助手凭据不属于源码。删除工作目录不会清除这些数据。

默认 Obsidian 目录为当前用户主目录下的 Pharness/Vault，首次启动会自动创建默认目录。第一次使用时，在 Obsidian 中选择“打开本地仓库”，选这个目录。也可在知识库页面绑定已有目录。用户确认后，Markdown 与附件会保存到 Pharness/主题/。发布后请直接在 Obsidian 中维护笔记；当前不做双向同步。

模型连接与模型列表保存在同一数据库中，API Key 不以明文写入数据库：Windows 使用当前用户的 DPAPI 加密后保存，macOS 存入登录钥匙串，Linux 存入 Secret Service（secret-tool）。没有可用的钥匙串时，退化为数据库目录下 model-keys/ 中仅当前用户可读（0600）的文件，这种方式没有加密。保护边界是系统账户，同一账户下运行的程序仍可能取回密钥。在「模型路由」中删除某个连接或点击“全部删除”，会同时删除对应模型和保存的 Key；Key 被服务拒绝时也会自动清除。

项目开发版可在 Git 忽略的 .local/settings.json 中设置 agentsMemory 字段指向本机记忆库，也可在界面中绑定。初次绑定后以数据库记录为准。用户数据不写入安装包。应用层目前不提供静态加密。

## 验证与分发

运行 npm test 进行离线测试。Rust 端运行 cargo test --locked --manifest-path src-tauri/Cargo.toml；仓库根目录的 rust-toolchain.toml 固定 Rust 1.93.0，rustup 会按该版本自动安装。先运行 node scripts/prepare.mjs 暂存平台 Node 资源。三平台安装包需要分平台构建和安装验收，见 [打包说明](docs/packaging.md)。设计沿革见 [版本索引](docs/design/README.md)。

## 当前边界

- 自动路由覆盖兼容 Chat Completions 的文本服务。质量与价格为启发式估计。缓存命中取服务商用量字段，不提供客户端 KV 引擎。
- 助手发现和可用性分开。内置 [agent-cast](https://github.com/KKKKhazix/khazix-skills/tree/main/agent-cast)，见 [MIT 授权](vendor/agent-cast/LICENSE)。需要 Python 3 及各助手自身的安装和登录。Pi 无 ACP 时支持只读文本直连。
- 浏览器版用于本机项目、记录和知识管理。模型连接与本机助手实际派发在桌面版中开放。
- 桌面操控、通用 Cordis 宿主、通用 MCP、自动多 Agent 编排仍在设计中。
