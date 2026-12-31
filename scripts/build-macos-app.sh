#!/usr/bin/env bash
# 编译 Apple Silicon 原生 macOS 桌面应用（含 DesignSystem 与自定义应用图标）并打包
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
MACOS_DIR="$PROJECT_ROOT/macos"
DMG_PATH="${1:-$PROJECT_ROOT/dist/科研工作台-arm64.dmg}"
mkdir -p "$(dirname "$DMG_PATH")"
DMG_PATH="$(cd "$(dirname "$DMG_PATH")" && pwd -P)/$(basename "$DMG_PATH")"
build_stage="$(mktemp -d)"
trap 'rm -rf "$build_stage"' EXIT
APP_BUNDLE="$build_stage/ResearchWorkbench.app"


echo "==> [1/4] 编译 SwiftUI 原生桌面端（Apple Silicon arm64 Release）..."
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources"

SDK_PATH="$(xcrun --show-sdk-path)"
SWIFT_FILES=("$MACOS_DIR"/Sources/ResearchWorkbenchApp/{Models,Services,Views}/*.swift "$MACOS_DIR/Sources/ResearchWorkbenchApp/ResearchWorkbenchApp.swift")

swiftc -O \
  -target arm64-apple-macosx14.0 \
  -sdk "$SDK_PATH" \
  -parse-as-library \
  -framework SwiftUI \
  -framework AppKit \
  -framework Security \
  -framework Foundation \
  "${SWIFT_FILES[@]}" \
  -o "$APP_BUNDLE/Contents/MacOS/ResearchWorkbenchApp"

echo "==> [2/4] 生成原生 macOS 应用图标（AppIcon.icns）..."
ICONSET_DIR="$build_stage/AppIcon.iconset"
rm -rf "$ICONSET_DIR"
mkdir -p "$ICONSET_DIR"
swift -e '
import AppKit
let sizes = [16, 32, 64, 128, 256, 512]
let outDir = CommandLine.arguments[1]
for s in sizes {
  for scale in [1, 2] {
    let px = s * scale
    let img = NSImage(size: NSSize(width: px, height: px))
    img.lockFocus()
    let rect = NSRect(x: 0, y: 0, width: px, height: px)
    let path = NSBezierPath(roundedRect: rect.insetBy(dx: CGFloat(px)*0.06, dy: CGFloat(px)*0.06), xRadius: CGFloat(px)*0.22, yRadius: CGFloat(px)*0.22)
    let grad = NSGradient(starting: NSColor(calibratedRed: 0.16, green: 0.36, blue: 0.92, alpha: 1), ending: NSColor(calibratedRed: 0.36, green: 0.24, blue: 0.86, alpha: 1))
    grad?.draw(in: path, angle: -45)
    let attrs: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: CGFloat(px) * 0.48, weight: .semibold),
      .foregroundColor: NSColor.white
    ]
    let str = NSAttributedString(string: "⚛", attributes: attrs)
    let sz = str.size()
    str.draw(at: NSPoint(x: (CGFloat(px) - sz.width)/2, y: (CGFloat(px) - sz.height)/2))
    img.unlockFocus()
    if let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) {
      let name = scale == 1 ? "icon_\(s)x\(s).png" : "icon_\(s)x\(s)@2x.png"
      try? png.write(to: URL(fileURLWithPath: outDir + "/" + name))
    }
  }
}
' "$ICONSET_DIR"
iconutil -c icns "$ICONSET_DIR" -o "$APP_BUNDLE/Contents/Resources/AppIcon.icns" 2>/dev/null || true
rm -rf "$ICONSET_DIR"

echo "==> [3/4] 写入 Info.plist 并进行本地 ad-hoc 签名..."
cat > "$APP_BUNDLE/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>ResearchWorkbenchApp</string>
  <key>CFBundleIdentifier</key>
  <string>com.researchagent.workbench.macos</string>
  <key>CFBundleName</key>
  <string>科研 Agent 工作台</string>
  <key>CFBundleDisplayName</key>
  <string>科研 Agent 工作台</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleVersion</key>
  <string>3.8.1</string>
  <key>CFBundleShortVersionString</key>
  <string>3.8.1</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST

resources="$APP_BUNDLE/Contents/Resources"
runtime_version=v24.14.0
runtime_cache="${TMPDIR:-/tmp}/research-workbench-runtime"
distribution="node-$runtime_version-darwin-arm64"
if [[ -z "${WORKBENCH_NODE_DIST:-}" ]]; then
  mkdir -p "$runtime_cache"
  if [[ ! -x "$runtime_cache/$distribution/bin/node" ]]; then
    (cd "$runtime_cache"
     curl -fsSLO "https://nodejs.org/dist/$runtime_version/$distribution.tar.gz"
     curl -fsSL "https://nodejs.org/dist/$runtime_version/SHASUMS256.txt" | grep "  $distribution.tar.gz$" | shasum -a 256 -c -
     tar -xzf "$distribution.tar.gz")
  fi
fi
node_dist="${WORKBENCH_NODE_DIST:-$runtime_cache/$distribution}"
mkdir -p "$resources/runtime" "$resources/server"
cp "$node_dist/bin/node" "$node_dist/LICENSE" "$resources/runtime/"
ditto "$PROJECT_ROOT/server/src" "$resources/server/src"
ditto "$PROJECT_ROOT/server/skills" "$resources/server/skills"
ditto "$PROJECT_ROOT/web" "$resources/web"
xattr -cr "$APP_BUNDLE"
codesign --force --sign - "$resources/runtime/node"
codesign --force --sign - "$APP_BUNDLE"
codesign --verify --deep --strict "$APP_BUNDLE"

echo "==> [4/4] 打包并校验安装镜像..."
bash "$SCRIPT_DIR/package-dmg.sh" "$APP_BUNDLE" "$DMG_PATH"
