import XCTest
@testable import ResearchWorkbenchApp

final class AppModelTests: XCTestCase {
    func testStatusFormattingInSimplifiedChinese() {
        XCTAssertEqual(WorkbenchStatusFormatter.label(for: "awaiting_review"), "待审核")
        XCTAssertEqual(WorkbenchStatusFormatter.label(for: "approved"), "已批准")
        XCTAssertEqual(WorkbenchStatusFormatter.label(for: "needs_recheck"), "待复核")
        XCTAssertEqual(WorkbenchStatusFormatter.label(for: "connected"), "已连接")
    }

    func testDecodeServerProfile() throws {
        let json = """
        {
          "id": "srv_shanghai_default",
          "name": "Shanghai 主算力服务器",
          "ssh_alias": "shanghai",
          "host": "shanghai",
          "port": 22,
          "remote_dir": "~/research-workbench",
          "service_url": "http://localhost:18921",
          "tunnel_local_port": 18921,
          "tunnel_status": "configured",
          "is_active": true,
          "status": "connected"
        }
        """
        let decoded = try JSONDecoder().decode(ServerProfile.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.ssh_alias, "shanghai")
        XCTAssertTrue(decoded.is_active)
        XCTAssertEqual(decoded.tunnel_local_port, 18921)
    }
}
