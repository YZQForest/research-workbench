import Foundation

public struct ResearchProject: Codable, Identifiable, Sendable {
    public let id: String
    public let title: String
    public let direction: String
    public let mode: String
    public let workspace_path: String
    public let active_server_id: String?
    public let created_at: String
    public let updated_at: String
}

public struct ResearchPathOption:Codable,Identifiable,Sendable { public let id,name:String }
public struct RouteRecommendation:Codable,Sendable { public let action,reason:String }
public struct ResearchMethod:Codable,Sendable {
    public struct Source:Codable,Sendable { public let title,url,lesson:String }
    public let when,deliverable,check,after:String
    public let steps:[String]
    public let sources:[Source]
}
public struct StageAction: Codable, Identifiable, Sendable {
    public let practice:ResearchMethod?
    public let worksheet: [String]?
    public let outcome, symbol: String?
    public let id, title, instruction, input: String
}
public struct DeskDefinition: Codable, Sendable {
    public let paths:[ResearchPathOption]?
    public let defaults:[String:RouteRecommendation]?
    public let subtitle, fieldLabel, intent, question: String?
    public let title, icon, placeholder: String
    public let fields: [String]?
    public let actions: [StageAction]
}

public struct StageMeta: Codable, Sendable {
    public let key: String
    public let order: Int
    public let name: String
    public let desk: DeskDefinition?
    public let shortName: String
    public let deliverables: [String]
    public let reviewCheckpoint: String
}

public struct StageState: Codable, Identifiable, Sendable {
    public let recommendation:RouteRecommendation?
    public var id: String { stage_key }
    public let stage_key: String
    public let stage_order: Int
    public let status: String
    public let approved_candidate_id: String?
    public let approved_version_num: Int
    public let stale_reason: String?
    public let meta: StageMeta?
}

public struct CandidateVersion: Codable, Identifiable, Sendable {
    public let id: String
    public let stage_key: String
    public let run_id: String
    public let version_num: Int
    public let title: String
    public let summary: String
    public let artifacts: [OutputArtifact]?
    public let tool_label: String?
    public let is_approved: Bool
    public let created_at: String
}

public struct ProjectPlan:Codable,Sendable { public struct Step:Codable,Sendable {let stage,title,deliverable:String}; let assessment,model:String;let steps:[Step];let stale:Bool? }
public struct ProjectDetail: Codable, Identifiable, Sendable {
    public let plan:ProjectPlan?
    public let researchPath:String?
    public let id: String
    public let title: String
    public let direction: String
    public let mode: String
    public let stages: [StageState]
    public let runs: [WorkspaceRun]?
    public let materials: [Material]?
    public let candidates: [CandidateVersion]
}

public struct ServerProfile: Codable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let ssh_alias: String?
    public let host: String
    public let port: Int
    public let remote_dir: String
    public let service_url: String?
    public let tunnel_local_port: Int?
    public let tunnel_status: String
    public let is_active: Bool
    public let status: String
}

public struct ProviderProfile: Codable, Identifiable, Sendable {
    public let last_tested_at:String?
    public let id: String
    public let name: String
    public let models: [ModelChoice]?
    public let enabled: Bool?
    public var available: Bool { enabled != false && ["ready","configured_untested","configured"].contains(status) && !(models ?? []).isEmpty }
    public let vendor: String
    public let channel_type: String
    public let host_scope: String
    public let status: String
    public let credential_ref: String?
    public let compatibility_note: String?
}

public struct EnvCheckItem: Codable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let tier: String
    public let purpose: String
    public let status: String
    public let path: String
    public let version: String
    public let fixPlan: String
}

public struct EnvDoctorReport: Codable, Sendable {
    public let targetMachine: String
    public let checkedAt: String
    public let overallStatus: String
    public let items: [EnvCheckItem]
}

public struct ExtensionItem: Codable, Identifiable, Sendable {
    public let id: String
    public let kind: String
    public let scope: String
    public let name: String
    public let pinned_version: String
    public let run_location: String
    public let displayName: String?
    public let summary: String?
    public let scopeLabel: String?
    public let kindLabel: String?
    public let project_id: String?
    public let enabled: Bool?
    public let supportedStages: [String]?
    public let effectiveStatus: String
}

public struct PopularSkillEntry: Codable, Identifiable, Sendable {
    public var id: String { catalogId }
    public let catalogId: String
    public let name: String
    public let repoUrl: String
    public let starsApprox: String
    public let description: String
}

public enum WorkbenchStatusFormatter {
    public static func label(for status: String) -> String {
        switch status {
        case "pending": return "待开始"
        case "ready": return "就绪"
        case "awaiting_review": return "待审核"
        case "approved": return "已批准"
        case "needs_recheck": return "待复核"
        case "connected": return "已连接"
        case "unreachable": return "不可达"
        case "needs_config": return "待配置"
        case "needs_auth": return "待登录"
        case "needs_login": return "需登录"
        case "unavailable": return "不可用"
        case "configured_untested": return "已配置"
        case "callable": return "可调用"
        case "file_handoff": return "文件交接"
        case "web_entry": return "网页协作"
        case "running": return "运行中"
        case "failed": return "失败"
        case "succeeded": return "已完成"
        case "cancelled": return "已停止"
        case "untested": return "待检查"
        case "waiting_host": return "等待主机"
        case "disconnected": return "连接中断"
        default: return status
        }
    }
}

public struct ModelChoice: Codable, Identifiable, Sendable {
    public let efforts: [String]?
    public let id: String
    public let name: String
}

public struct Material: Codable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let content: String?
}

public struct WorkspaceRun: Codable, Identifiable, Sendable {
    public struct Environment:Codable,Sendable { public let practiceAction,researchPath:String? }
    public let envSnapshot:Environment?
    public let id: String
    public let stage_key: String
    public let status: String
    public let instruction: String?
    public let model_id: String?
    public let error_message: String?
    public let git_commit: String?
}

public struct OutputArtifact: Codable, Sendable { public let path: String }
