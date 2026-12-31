import Foundation
import Security

/// 使用 macOS 系统 Keychain 安全存取凭据（API Key / 服务端访问令牌），绝不明文写入工作区或 Git。
public final class KeychainStore: Sendable {
    public static let shared = KeychainStore()
    private let service = "com.researchagent.workbench.credentials"

    public init() {}

    @discardableResult
    public func save(secret: String, forAccount account: String) -> Bool {
        guard let data = secret.data(using: .utf8) else { return false }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        SecItemDelete(query as CFDictionary)

        var newItem = query
        newItem[kSecValueData as String] = data
        let status = SecItemAdd(newItem as CFDictionary, nil)
        return status == errSecSuccess
    }

    public func read(forAccount account: String, interactive: Bool = false) -> String? {
        var previous: DarwinBoolean = true
        if !interactive {
            guard SecKeychainGetUserInteractionAllowed(&previous)==errSecSuccess,
                  SecKeychainSetUserInteractionAllowed(false)==errSecSuccess else { return nil }
        }
        defer { if !interactive { SecKeychainSetUserInteractionAllowed(previous.boolValue) } }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    public func delete(forAccount account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        SecItemDelete(query as CFDictionary)
    }
}
