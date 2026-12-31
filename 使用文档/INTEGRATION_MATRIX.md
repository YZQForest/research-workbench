# 真实集成矩阵（Integration Matrix）

下表严格区分「已离线集成测试通过」「已编译打包验证」与「待用户在真机/联网环境验证」的状态，绝不将未实测的适配器冒充为真机联调通过。

| 功能 / 工具 | 入口 | 输入 | 执行宿主 | 输出 | 真实接入方式 | 已验证条件 | 待验证条件 |
|---|---|---|---|---|---|---|---|
| 主 Agent 六步循环与交接 | Mac App / Web / `/api/projects/:id/run` | 上游批准文件 + 用户指令 + 选定工具 | 本机或服务端 Node 26 | `handoff.md` + `manifest.json` + Git Commit | 真实文件写入 + SQLite 事务 | 离线集成测试通过 | 真实 LLM 长期多轮会话 |
| 并发审核与幂等锁 | `/api/projects/:id/approve` | 候选 ID + 动作 + 理由 + 设备 ID | 服务端 SQLite | 审核记录 + `APPROVED_CURRENT.json` + Git Tag | SQLite `BEGIN IMMEDIATE` + 唯一索引 | 两端并发批准离线测试通过（仅启动 1 次后继） | 多机跨网真实延迟压测 |
| 本机 Codex (ChatGPT Plus) 发现 | `/api/providers/codex/discover` | 无（探测本机 PATH 与客户端） | 仅本机 Mac (`mac_only`) | 认证状态、版本、可用模型列表 | 官方 `codex login status` & `codex exec` | 离线路径与防静默回退逻辑通过 | 需在已安装并登录 Codex 的 Mac 真机运行 |
| OpenAI / Anthropic API | `server/src/providers/llm-client.mjs` | 系统/阶段提示词 + 上下文 | 本机或远端服务器 | 模型正文 + 真实 Token 用量（缺失保持 null） | 官方 HTTPS REST API | 协议代码与口径隔离测试通过 | 需用户配置真实 API Key 联网验证 |
| 学术检索（DBLP / arXiv / BibTeX / RIS） | `server/src/executors/academic-search.mjs` | 关键词或 `.bib`/`.ris` 文件 | 本机或远端服务器 | 去重文献 JSON + 原文链接 + 检索记录 | DBLP JSON API / arXiv Atom API / 本地解析 | BibTeX/RIS 解析与去重离线测试通过 | 联网调用 DBLP/arXiv 实时接口待用户环境验证 |
| MCP 客户端（stdio & Streamable HTTP） | 扩展中心 `/api/extensions/:id/invoke` | 命令/参数或 HTTP URL + 授权头 | 本机或远端服务器 | 协议握手信息 + 工具列表 + 调用结果 | 标准 JSON-RPC 2.0（stdio 子进程 + Streamable HTTP） | 真实 stdio 子进程与 Streamable HTTP 握手+调用测试通过 | 连接外部第三方远程 MCP 服务 |
| Agent Skills (`SKILL.md`) 与热门目录 | 扩展中心 + `server/skills/` | 本地目录或 Git 仓库 URL | 兼容宿主（Codex/Claude Code 等） | 预览清单、版本固定、阶段提示词注入 | `agentskills.io` frontmatter 解析 + 精选高星目录（ARIS、anthropics/skills 等） | 本地 Skill 导入、固定版本、权限预览与软卸载测试通过 | 从 GitHub 联网克隆更新差异 |
| SSH 服务器管理与一键换服转发 | `/api/servers/*` + Mac/Web 界面 | SSH 别名（默认 `shanghai`）或主机端口 | 本机 Mac / 服务端 | 连接探测、目录预览、活跃服切换与转发端口 | OpenSSH 客户端 + 本地端口映射 | 换服逻辑、数据保护计划与重启断连核验测试通过 | 因对话沙盒隔离 `~/.ssh`，需用户在 Mac 终端/App 内直接点击测试 `shanghai` |
| Git & GitHub 集成 | `server/src/git/` | 课题仓库路径 / 分支 / 推送请求 | 本机 / 服务端 | 分支、Tag、Diff、安全扫描报告 | `git` + `gh` CLI | 既有历史保留、未提交保护、`.env` 拦截测试通过 | 真实 GitHub 远程仓库推送与 PR 创建 |
| 双向论文证据链 & 双领域案例 | `server/src/evidence/graph.mjs` + `cases/` | 真实 Python 评测脚本 + 审稿意见 | 本机 Python 3 / 远端 GPU | 可复算指标 JSON + 反向追溯链 + 投稿快照 | 真实 Python 脚本执行 + SQLite 证据图 | 视觉（秸秆覆盖率）与系统（缓存策略）全链路测试通过 | 接入用户真实田间数据集与大规模 GPU 训练 |
| macOS 原生桌面端 | `dist/ResearchWorkbench.app` | 服务端地址 + Keychain 凭据 | Apple Silicon macOS 14+ | 原生三栏工作台、选区回读、深浅色模式 | Swift 6 / SwiftUI + AppKit + Security.framework | Apple Silicon `arm64` 编译打包与本地 ad-hoc 签名通过 | 正式公证（Apple Developer ID）与 GUI 屏幕录制权限真机点测 |
