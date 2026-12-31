# 自托管部署、换服自动配置与备份恢复指南

## 1. 部署到自有服务器（以 `shanghai` 为例）

在你的 Mac 终端执行（请确保终端已配置 `~/.ssh/config` 且可直接连接 `shanghai`）：

```bash
# 1) 在远端准备目录并增量同步代码（严格保护远端 data/ 与数据库）
rsync -avz --exclude 'data/' --exclude '*.db' --exclude '.env' \
  ./server ./web ./cases shanghai:~/research-workbench/

# 2) 在远端启动服务端（监听 127.0.0.1:18920，仅允许受保护隧道或反向代理访问）
ssh shanghai 'cd ~/research-workbench/server && WORKBENCH_HOST=127.0.0.1 WORKBENCH_PORT=18920 WORKBENCH_DATA_DIR=~/research-workbench/data node src/index.mjs'
```

## 2. 在 App 内切换服务器与自动链接转发

1. 打开 macOS 原生 App（或 Web 工作台）进入 **「服务器与转发」** 标签页。
2. 点击 **「＋ 添加服务器」** 可随时添加任意新服务器。
3. 点击目标服务器上的 **「切换并自动配置转发」**：
   - 将新服务器设为活跃节点，并更新保存的转发配置；
   - 自动探测新服务器连通性与主机信息，并更新本地转发端口（如 `http://localhost:18921`、`18922`…）；
   - 使用已有隧道或 HTTPS 反向代理访问服务。直接使用 SSH 时，可在客户端运行 `ssh -N -L 18921:127.0.0.1:18920 shanghai`，然后打开 `http://127.0.0.1:18921`。

## 3. 安全与凭据边界

- **绝不跨机复制订阅凭据**：本机 Mac 上的 ChatGPT Plus (Codex) 订阅标记为 `mac_only`。Mac 关机后，若希望远端服务器自动推进下一阶段，请在服务器侧 `.env` 中配置独立的 API Key（如 `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`）。
- **macOS 凭据存储**：Mac 客户端使用系统 Keychain（`Security.framework`）存取访问令牌，绝不明文落盘。

## 4. 备份与恢复（实际可执行脚本）

工作区数据分布说明：
- **状态索引与审核锁**：`<DATA_DIR>/workbench.db`（SQLite WAL）
- **课题工作区、交接正文与 Git 历史**：`<DATA_DIR>/projects/<project_id>/`
- **投稿不可变快照**：`<DATA_DIR>/projects/<project_id>/snapshots/`

### 执行备份
```bash
bash scripts/backup.sh ./data ./workbench-backup.tar.gz
```
脚本会自动计算每个文件的 SHA-256 写入 `backup_manifest.json`，并自动排除 `.auth_token` 敏感文件。

### 执行恢复并核验完整性
```bash
bash scripts/restore.sh ./workbench-backup.tar.gz ./restored-data
```
恢复脚本会逐项比对 `backup_manifest.json`，明确区分：
- `availableFiles`（可用产物数量）
- `missingOrUnmountedFiles`（未连接存储或缺失文件清单）
绝不会将找不到产物误报为一次新的成功运行。
