import SwiftUI

public enum WorkbenchTheme {
    public static let accent = Color(red: 0.23, green: 0.44, blue: 0.95)
    public static let success = Color(red: 0.11, green: 0.66, blue: 0.36)
    public static let warning = Color(red: 0.88, green: 0.52, blue: 0.08)
    public static let danger = Color(red: 0.86, green: 0.24, blue: 0.24)
    public static let cardRadius: CGFloat = 12
    public static let controlRadius: CGFloat = 8
}

public struct StatusPill: View {
    public let text: String
    public let tone: Tone

    public enum Tone {
        case neutral, accent, success, warning, danger

        var color: Color {
            switch self {
            case .neutral: return .secondary
            case .accent: return WorkbenchTheme.accent
            case .success: return WorkbenchTheme.success
            case .warning: return WorkbenchTheme.warning
            case .danger: return WorkbenchTheme.danger
            }
        }
    }

    public init(_ text: String, tone: Tone = .neutral) {
        self.text = text
        self.tone = tone
    }

    public static func tone(for status: String) -> Tone {
        switch status {
        case "approved", "ready", "connected", "callable", "forwarding", "configured":
            return .success
        case "awaiting_review", "needs_config", "needs_auth", "needs_login", "untested":
            return .warning
        case "needs_recheck", "unreachable", "failed", "unavailable", "disconnected":
            return .danger
        case "running", "in_progress":
            return .accent
        default:
            return .neutral
        }
    }

    public var body: some View {
        HStack(spacing: 5) {
            Circle()
                .fill(tone.color)
                .frame(width: 6, height: 6)
            Text(text)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(tone == .neutral ? Color.secondary : tone.color)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3.5)
        .background(tone.color.opacity(0.12))
        .clipShape(Capsule())
    }
}

public struct WorkbenchCard<Content: View>: View {
    public let title: String?
    public let subtitle: String?
    public let icon: String?
    private let content: Content

    public init(title: String? = nil, subtitle: String? = nil, icon: String? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.subtitle = subtitle
        self.icon = icon
        self.content = content()
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let title {
                HStack(alignment: .center, spacing: 8) {
                    if let icon {
                        Image(systemName: icon)
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(WorkbenchTheme.accent)
                            .frame(width: 24, height: 24)
                            .background(WorkbenchTheme.accent.opacity(0.12))
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(title)
                            .font(.system(size: 14, weight: .semibold))
                        if let subtitle, !subtitle.isEmpty {
                            Text(subtitle)
                                .font(.system(size: 11.5))
                                .foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                }
            }
            content
        }
        .padding(16)
        .background(Color(nsColor: .controlBackgroundColor))
        .clipShape(RoundedRectangle(cornerRadius: WorkbenchTheme.cardRadius))
        .overlay(
            RoundedRectangle(cornerRadius: WorkbenchTheme.cardRadius)
                .stroke(Color(nsColor: .separatorColor).opacity(0.65), lineWidth: 1)
        )
    }
}

public struct EmptyStateCard: View {
    public let icon: String
    public let title: String
    public let message: String
    public let actionTitle: String?
    public let action: (() -> Void)?

    public init(icon: String, title: String, message: String, actionTitle: String? = nil, action: (() -> Void)? = nil) {
        self.icon = icon
        self.title = title
        self.message = message
        self.actionTitle = actionTitle
        self.action = action
    }

    public var body: some View {
        VStack(spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 32, weight: .light))
                .foregroundStyle(WorkbenchTheme.accent.opacity(0.85))
                .frame(width: 58, height: 58)
                .background(WorkbenchTheme.accent.opacity(0.08))
                .clipShape(Circle())
            Text(title)
                .font(.system(size: 15, weight: .semibold))
            Text(message)
                .font(.system(size: 12.5))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 360)
            if let actionTitle, let action {
                Button(actionTitle, action: action)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.regular)
                    .padding(.top, 4)
            }
        }
        .frame(maxWidth: .infinity, minHeight: 220)
        .padding(24)
        .background(Color(nsColor: .controlBackgroundColor).opacity(0.6))
        .clipShape(RoundedRectangle(cornerRadius: WorkbenchTheme.cardRadius))
        .overlay(
            RoundedRectangle(cornerRadius: WorkbenchTheme.cardRadius)
                .stroke(Color(nsColor: .separatorColor).opacity(0.5), style: StrokeStyle(lineWidth: 1, dash: [5, 4]))
        )
    }
}
