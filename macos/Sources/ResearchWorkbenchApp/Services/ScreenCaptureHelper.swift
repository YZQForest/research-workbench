import AppKit
import Foundation

/// macOS 原生屏幕选区回读助手（仅在用户主动触发时启动选区，绝不后台静默截屏）。
/// 若未授予屏幕录制权限或用户按 ESC 取消，则优雅回退至剪贴板粘贴/上传。
@MainActor
public final class ScreenCaptureHelper {
    public static func captureInteractiveRegion() -> (imagePath: String?, cancelledOrDenied: Bool, note: String) {
        let outPath = NSTemporaryDirectory() + "workbench_capture_\(UUID().uuidString.prefix(8)).png"
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        process.arguments = ["-i", "-x", outPath]
        do {
            try process.run()
            process.waitUntilExit()
            if process.terminationStatus == 0 && FileManager.default.fileExists(atPath: outPath) {
                return (outPath, false, "已捕获选区截图，可校对后作为外部 AI 待审核材料。")
            }
            return (nil, true, "已取消选区或未授予屏幕录制权限，请改用粘贴回答或上传文本。")
        } catch {
            return (nil, true, "无法启动系统选区工具：\(error.localizedDescription)，请使用粘贴功能。")
        }
    }

    public static func readClipboardText() -> String {
        NSPasteboard.general.string(forType: .string) ?? ""
    }

    public static func copyToClipboard(_ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }
}
