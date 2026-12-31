#!/usr/bin/env bash
# 实际可执行的科研工作台备份脚本：打包 SQLite 数据库、工作区项目、Git 历史与校验清单
# 用法: bash scripts/backup.sh [数据目录] [输出备份文件路径.tar.gz]
set -euo pipefail

DATA_DIR="${1:-./data}"
OUT_FILE="${2:-./workbench-backup-$(date +%Y%m%d-%H%M%S).tar.gz}"

if [ ! -d "$DATA_DIR" ]; then
  echo "错误：数据目录不存在: $DATA_DIR" >&2
  exit 1
fi

TMP_MANIFEST="$(mktemp)"
node -e "
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dataDir = path.resolve(process.argv[1]);
const files = [];
function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === '.auth_token') continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else {
      const h = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      files.push({ rel: path.relative(dataDir, p), size: fs.statSync(p).size, sha256: h });
    }
  }
}
walk(dataDir);
fs.writeFileSync(process.argv[2], JSON.stringify({ createdAt: new Date().toISOString(), fileCount: files.length, files }, null, 2));
" "$DATA_DIR" "$TMP_MANIFEST"

cp "$TMP_MANIFEST" "$DATA_DIR/backup_manifest.json"
rm -f "$TMP_MANIFEST"

tar -czf "$OUT_FILE" --exclude='.auth_token' -C "$DATA_DIR" .
echo "备份完成：$OUT_FILE"
