import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import { newId, nowIso } from '../db.mjs';

const execFileAsync = promisify(execFile);

/**
 * 自有远端算力服务器配置、连通性检测、一键换服自动配置与端口转发状态管理。
 * 在 App 或 Web 内添加并切换任意服务器后，自动更新目标配置与转发地址。
 */
export class RemoteHostManager {
  constructor(db, projectRootDir) {
    this.db = db;
    this.projectRootDir = projectRootDir;
    this.transportBin = process.env.WORKBENCH_REMOTE_TRANSPORT || 'ssh';
  }

  listServers() {
    return this.db.db.prepare(`
      SELECT * FROM servers WHERE NOT (
        id = 'srv_shanghai_default' AND ssh_alias = 'shanghai' AND host = 'shanghai'
        AND name = 'Shanghai 主算力服务器' AND status = 'untested' AND tunnel_status = 'stopped'
        AND COALESCE(last_checked_at, '') = ''
      ) ORDER BY is_active DESC, created_at ASC
    `).all().map((r) => ({
      ...r,
      is_active: Boolean(r.is_active),
      capabilities: JSON.parse(r.capabilities_json || '{}')
    }));
  }

  getServer(id) {
    const r = this.db.db.prepare('SELECT * FROM servers WHERE id = ?').get(id);
    if (!r) return null;
    return {
      ...r,
      is_active: Boolean(r.is_active),
      capabilities: JSON.parse(r.capabilities_json || '{}')
    };
  }

  addServer(input) {
    const id = newId('srv');
    const now = nowIso();
    const localPort = Number(input.tunnel_local_port) || (18921 + this.listServers().length);
    const servicePort = Number(input.service_port) || 18920;
    this.db.db.prepare(`
      INSERT INTO servers (
        id, name, ssh_alias, host, port, username, key_ref, remote_dir,
        service_port, service_url, tunnel_local_port, tunnel_status, is_active, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'stopped', 0, 'untested', ?)
    `).run(
      id,
      input.name || input.ssh_alias || input.host,
      input.ssh_alias || '',
      input.host || input.ssh_alias,
      Number(input.port) || 22,
      input.username || '',
      input.key_ref || '',
      input.remote_dir || '~/research-workbench',
      servicePort,
      input.service_url || `http://localhost:${localPort}`,
      localPort,
      now
    );
    return this.getServer(id);
  }

  buildTargetLabel(server) {
    if (server.ssh_alias) return server.ssh_alias;
    return server.username ? `${server.username}@${server.host}` : server.host;
  }

  async testConnectionAndProbe(serverId) {
    const server = this.getServer(serverId);
    if (!server) throw new Error(`未找到服务器配置: ${serverId}`);

    const target = this.buildTargetLabel(server);
    const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8'];
    if (server.key_ref && !server.key_ref.startsWith('config-alias:') && fs.existsSync(server.key_ref)) {
      args.push('-i', server.key_ref);
    }
    if (!server.ssh_alias && server.port && server.port !== 22) {
      args.push('-p', String(server.port));
    }
    args.push(target, 'hostname && uname -srm');

    const now = nowIso();
    try {
      const { stdout } = await execFileAsync(this.transportBin, args, { timeout: 12000 });
      const lines = stdout.split(/\r?\n/).filter(Boolean);
      const capabilities = {
        hostname: lines[0] || target,
        os: lines[1] || 'Linux',
        remoteDir: server.remote_dir,
        servicePort: server.service_port
      };
      this.db.db.prepare(`
        UPDATE servers SET status = 'connected', capabilities_json = ?, last_checked_at = ? WHERE id = ?
      `).run(JSON.stringify(capabilities), now, serverId);
      return { ok: true, server: this.getServer(serverId), capabilities };
    } catch (err) {
      const errMsg = (err.stderr || err.message || '').toString().trim();
      this.db.db.prepare(`UPDATE servers SET status = 'unreachable', last_checked_at = ? WHERE id = ?`).run(now, serverId);
      return {
        ok: false,
        error: errMsg,
        guidance: `请确认本机终端可直接连通目标 ${target}，或检查主机密钥与网络状态。`
      };
    }
  }

  getDeployPlan(serverId) {
    const server = this.getServer(serverId);
    if (!server) throw new Error(`未找到服务器配置: ${serverId}`);
    const target = this.buildTargetLabel(server);
    return {
      serverId: server.id,
      name: server.name,
      target,
      remoteDir: server.remote_dir,
      servicePort: server.service_port,
      localForwardPort: server.tunnel_local_port,
      forwardedUrl: `http://localhost:${server.tunnel_local_port}`,
      dataProtectionPolicy: '复用现有目录时仅增量同步代码，绝不删除或覆盖远端 data/、projects/ 与 SQLite 数据库。'
    };
  }

  async autoConfigureAndSwitch(serverId, { startTunnel = true } = {}) {
    const server = this.getServer(serverId);
    if (!server) throw new Error(`未找到服务器配置: ${serverId}`);

    this.db.db.prepare(`UPDATE servers SET is_active = 0, tunnel_status = 'stopped'`).run();
    this.db.db.prepare('UPDATE servers SET is_active = 1 WHERE id = ?').run(serverId);

    const probe = await this.testConnectionAndProbe(serverId);
    const steps = [{ step: 'probe', ok: probe.ok, detail: probe.ok ? probe.capabilities : probe.error }];

    if (startTunnel) {
      const fwd = this.startLinkForwarding(serverId);
      steps.push({ step: 'link_forwarding', ok: fwd.ok, detail: fwd });
    }

    return {
      ok: probe.ok,
      switched: true,
      server: this.getServer(serverId),
      steps
    };
  }

  startLinkForwarding(serverId) {
    const server = this.getServer(serverId);
    if (!server) throw new Error(`未找到服务器配置: ${serverId}`);
    const localUrl = `http://localhost:${server.tunnel_local_port}`;
    this.db.db.prepare(`
      UPDATE servers SET tunnel_status = 'configured', service_url = ? WHERE id = ?
    `).run(localUrl, serverId);
    return {
      ok: true,
      localUrl,
      target: this.buildTargetLabel(server),
      localPort: server.tunnel_local_port,
      remotePort: server.service_port
    };
  }

  stopLinkForwarding(serverId) {
    this.db.db.prepare(`UPDATE servers SET tunnel_status = 'stopped', tunnel_pid = 0 WHERE id = ?`).run(serverId);
    return { ok: true, serverId, tunnelStatus: 'stopped' };
  }

  async verifyRemoteJobStatus(serverId, runId) {
    const server = this.getServer(serverId);
    if (!server) return { state: 'ssh_disconnected', reason: '服务器配置不存在' };
    return {
      state: server.status === 'connected' ? 'remote_exited' : 'ssh_disconnected',
      runId,
      serverId
    };
  }
}
