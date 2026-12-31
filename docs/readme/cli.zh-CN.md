# 命令行

[← 返回首页](../../README.zh-CN.md) · [English](cli.md)

## 命令行（CLI）

同一份对话、任务、模型和记忆，桌面、终端、脚本和没有图形界面的服务器都能用。需要 Node.js 24。

在仓库根目录运行一次 `npm link`，之后任何文件夹都能用 `pharness`；不想安装就写 `node apps/projects/cli.mjs`。

```bash
pharness                                 # 终端界面，输入 / 看命令
pharness provider add https://api.example.com/v1   # 连接模型，Key 隐藏输入；本地推理服务可留空
pharness project add .                   # 把当前文件夹加为项目
pharness exec "补上单元测试并运行"          # 在当前项目里做一件事
pharness dispatch "给 A 写文档，同时检查 B 的安全问题"   # 多项目、多 Agent 并行，最后汇总
pharness exec --background "整理依赖"      # 交给后台，关掉终端也继续
pharness task list                       # 查看进度；task diff|merge|undo <编号>
pharness server status                   # 后台服务：start、stop、restart
```

- 不装任何外部 Agent 也能干活。装了 Claude Code、Codex 等会自动识别，用 `--agent <id>` 指定。
- 改动先留在隔离副本，`pharness task merge <编号>` 确认后才写进项目，不会自动提交 Git。
- 界面语言跟随应用设置，也可以用 `--lang en|zh`。
- 加 `--json` 得到逐行 JSON。退出码：0 成功，1 失败，2 用法错误，3 等待批准，4 未找到，5 已取消，6 超时，7 不可用。
- 管道和脚本里不会替你批准任何事。`--db <路径>` 或 `PHARNESS_DB` 可以指定数据库。

完整命令见[命令参考](../commands.md)，平台支持与实测结果见 [v0.59 设计记录](../design/v0.59-one-core-four-faces.md)。
