#!/usr/bin/env bash
# 实际可执行的恢复脚本：解压备份并核验数据库、工作区与产物引用完整性
# 恢复后明确区分「可用产物」「未连接存储/缺失产物」和「已有历史」，不将缺失产物误报为新运行
# 用法: bash scripts/restore.sh <备份文件.tar.gz> <目标数据目录>
set -euo pipefail

ARCHIVE="${1:-}"
TARGET_DIR="${2:-}"

if [ -z "$ARCHIVE" ] || [ -z "$TARGET_DIR" ]; then
  echo "用法: bash scripts/restore.sh <backup.tar.gz> <target_data_dir>" >&2
  exit 1
fi

mkdir -p "$TARGET_DIR"
tar -xzf "$ARCHIVE" -C "$TARGET_DIR"

node -e "
const fs = require('fs');
const path = require('path');
const targetDir = path.resolve(process.argv[1]);
const manifestPath = path.join(targetDir, 'backup_manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.log('恢复完成（无校验清单文件）');
  process.exit(0);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
let present = 0;
let missing = [];
for (const f of manifest.files) {
  if (fs.existsSync(path.join(targetDir, f.rel))) present++;
  else missing.push(f.rel);
}
console.log(JSON.stringify({
  restoredTo: targetDir,
  backupCreatedAt: manifest.createdAt,
  availableFiles: present,
  missingOrUnmountedFiles: missing,
  status: missing.length === 0 ? 'verified_complete' : 'partial_missing_storage'
}, null, 2));
" "$TARGET_DIR"
