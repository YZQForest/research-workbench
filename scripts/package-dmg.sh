#!/usr/bin/env bash
# 在本机 Mac 终端一键生成可拖拽安装的 .dmg 安装镜像（兼容 macOS 27 diskutil 与旧版 hdiutil）
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
if [[ $# -eq 0 ]]; then exec bash "$SCRIPT_DIR/build-macos-app.sh"; fi
[[ $# -eq 2 && -d "$1" ]] || { echo "需要 App 路径与输出 DMG 路径" >&2; exit 2; }
APP_BUNDLE="$1"
DMG_PATH="$2"
DMG_STAGING="$(mktemp -d)"
image_dir="$(mktemp -d "$(dirname "$DMG_PATH")/.workbench-image.XXXXXX")"
image="$image_dir/release.dmg"
trap 'rm -rf "$DMG_STAGING" "$image_dir"' EXIT

ditto --noextattr --norsrc "$APP_BUNDLE" "$DMG_STAGING/ResearchWorkbench.app"
codesign --verify --deep --strict "$DMG_STAGING/ResearchWorkbench.app"
ln -s /Applications "$DMG_STAGING/Applications"

echo "==> 正在生成 macOS DMG 安装镜像..."
if diskutil image create from "$DMG_STAGING" --volumeName "科研 Agent 工作台" --format UDZO "$image" 2>/dev/null; then
  echo "==> 已使用 diskutil 生成 DMG"
else
  hdiutil create -volname "科研 Agent 工作台" -srcfolder "$DMG_STAGING" -ov -format UDZO "$image"
fi

rm -rf "$DMG_STAGING"
hdiutil verify "$image"
mv "$image" "$DMG_PATH"
echo "DMG 安装包已生成：$DMG_PATH"
