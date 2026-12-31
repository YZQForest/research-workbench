import { catalog, compatibleProfile, registeredProfile, providerCredential, discoverModels } from './catalog.mjs';
import { newId, nowIso } from '../db.mjs';
import { discoverLocalCodex } from './codex-discovery.mjs';

export class ProviderManager {
  constructor(db) {
    this.db = db;
    this.seedDefaults();
    this.db.db.exec(`
      UPDATE projects SET default_provider_id='prov_codex_local_sub', default_model_id='codex-default' WHERE default_provider_id='prov_offline_test';
      UPDATE stage_states SET selected_provider_id='prov_codex_local_sub', selected_model_id='codex-default' WHERE selected_provider_id='prov_offline_test';
    `);
    this.localKeys = new Map();
    if (process.env.WORKBENCH_DESKTOP_SESSION) {
      for (const [id,key] of Object.entries(JSON.parse(process.env.WORKBENCH_SAVED_CONNECTIONS || '{}'))) this.localKeys.set(id,key);
      delete process.env.WORKBENCH_SAVED_CONNECTIONS;
    }
  }

  localKey(provider) {
    return providerCredential(provider, this.localKeys.get(provider.id));
  }

  async refreshModels(id, key) {
    const provider = this.getProvider(id);
    const profile = provider && registeredProfile(provider);
    if (!profile || profile.base !== provider.base_url || provider.credential_ref !== 'env:' + profile.env)
      throw new Error('供应商地址与凭据登记不匹配。');
    const secret = key ?? this.localKey(provider);
    if (!secret) throw new Error('请在服务器设置 ' + provider.credential_ref.slice(4) + ' 后重启服务，或在 Mac 本机输入密钥。');
    const inventory=[];
    const models = await discoverModels(provider, secret, fetch, inventory);
    this.updateProvider(id, {models,quota:{...provider.quota,inventory,namesVersion:3}, status:'ready', last_tested_at:nowIso()});
    if (key) this.localKeys.set(id, key);
    return models.length;
  }

  seedDefaults() {
    const codex = discoverLocalCodex();
    const now = nowIso();

    // 1. 本机 Codex 订阅连接（仅限本机 Mac，与 API Key 严格分开）
    this.db.db.prepare(`
      INSERT OR IGNORE INTO providers (
        id, name, vendor, channel_type, host_scope, base_url, credential_ref,
        models_json, quota_json, compatibility_note, enabled, status, last_tested_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'prov_codex_local_sub',
      'Codex（本机 ChatGPT 订阅）',
      'OpenAI',
      'subscription',
      'mac_only',
      'local://codex-cli',
      'local-codex-session',
      JSON.stringify(codex.models || []),
      JSON.stringify({
        binaryPath: codex.binaryPath,
        plan: codex.plan || '未检测到有效本机订阅',
        remaining: null,
        resetAt: null,
        quotaSource: codex.authenticated ? 'codex_cli_status' : 'unknown'
      }),
      '仅在本机已登录 Codex 的 Mac 上可用；严禁将订阅凭据复制到远端服务器。',
      1,
      codex.authenticated ? 'ready' : 'needs_login',
      now,
      now
    );

    this.db.db.prepare("UPDATE providers SET name=? WHERE id='prov_codex_local_sub' AND name=?")
      .run('Codex（本机 ChatGPT 订阅）','Codex（本机 ChatGPT Plus 订阅）');
    for (const entry of catalog) this.installProfile(entry);
    if (this.getProvider('prov_codex_local_sub')?.last_tested_at !== now) this.refreshCodexDiscovery(codex);
  }

  addCompatible(name,address) {
    const profile = compatibleProfile(name,address);
    this.installProfile(profile);
    return this.getProvider(profile.id);
  }

  installProfile(entry) {
    const insert = this.db.db.prepare(`
      INSERT OR IGNORE INTO providers (id,name,vendor,channel_type,host_scope,base_url,credential_ref,models_json,quota_json,compatibility_note,enabled,status,last_tested_at,created_at)
      VALUES (?,?,?,'api_key','any',?,?,'[]','{}','按所选 API 账户计费',1,'needs_config','',?)
    `);
    insert.run(entry.id, entry.name, entry.vendor, entry.base, 'env:' + entry.env, nowIso());
  }

  listProviders() {
    const rows = this.db.db.prepare("SELECT * FROM providers WHERE channel_type != 'offline_test' ORDER BY created_at ASC").all();
    return rows.map((r) => ({
      ...r,
      status: this.connectionStatus(r),
      enabled: Boolean(r.enabled),
      models: JSON.parse(r.models_json || '[]'),
      quota: JSON.parse(r.quota_json || '{}')
    }));
  }

  connectionStatus(provider) {
    if (registeredProfile(provider)) {
      if (!this.localKey(provider)) return 'needs_config';
      if (this.localKeys.has(provider.id)) return 'ready';
      if (provider.status === 'needs_config') return 'configured_untested';
    }
    return provider.status;
  }

  getProvider(id) {
    const r = this.db.db.prepare('SELECT * FROM providers WHERE id = ?').get(id);
    if (!r) return null;
    return {
      ...r,
      enabled: Boolean(r.enabled),
      models: JSON.parse(r.models_json || '[]'),
      quota: JSON.parse(r.quota_json || '{}')
    };
  }

  refreshCodexDiscovery(info = discoverLocalCodex()) {
    const status = info.authenticated ? 'ready' : (info.found ? 'needs_login' : 'unavailable');
    this.db.db.prepare(`
      UPDATE providers
      SET status = ?, models_json = ?, quota_json = ?, last_tested_at = ?
      WHERE id = 'prov_codex_local_sub'
    `).run(
      status,
      JSON.stringify(info.models || []),
      JSON.stringify({
        plan: info.plan || '未登录',
        binaryPath: info.binaryPath,
        version: info.version,
        authMethod: info.authMethod,
        needsLogin: info.needsLogin,
        loginCommand: info.loginCommand,
        note: info.note
      }),
      nowIso()
    );
    return info;
  }

  createProvider(input) {
    const id = newId('prov');
    const now = nowIso();
    this.db.db.prepare(`
      INSERT INTO providers (
        id, name, vendor, channel_type, host_scope, base_url, credential_ref,
        models_json, quota_json, compatibility_note, enabled, status, last_tested_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      input.name,
      input.vendor || 'Custom',
      input.channel_type || 'api_key',
      input.host_scope || 'any',
      input.base_url || '',
      input.credential_ref || '',
      JSON.stringify(input.models || []),
      JSON.stringify(input.quota || { plan: 'custom', remaining: null, resetAt: null }),
      input.compatibility_note || '',
      input.enabled === false ? 0 : 1,
      'configured_untested',
      '',
      now
    );
    return this.getProvider(id);
  }

  updateProvider(id, patch) {
    const existing = this.getProvider(id);
    if (!existing) return null;
    this.db.db.prepare(`
      UPDATE providers
      SET name = ?, base_url = ?, credential_ref = ?, enabled = ?,
          models_json = ?, quota_json = ?, status = ?, last_tested_at = ?
      WHERE id = ?
    `).run(
      patch.name ?? existing.name,
      patch.base_url ?? existing.base_url,
      patch.credential_ref ?? existing.credential_ref,
      patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : (existing.enabled ? 1 : 0),
      patch.models ? JSON.stringify(patch.models) : existing.models_json,
      patch.quota ? JSON.stringify(patch.quota) : existing.quota_json,
      patch.status ?? existing.status,
      patch.last_tested_at ?? existing.last_tested_at,
      id
    );
    return this.getProvider(id);
  }

  /**
   * 检查执行资格：若用户选了 mac_only 订阅但在远端 Web/Server 发起，
   * 或订阅已耗尽，返回明确状态与可选路径，绝不静默切换到付费 API。
   */
  checkExecutionEligibility({ providerId, executionTarget = 'local_mac', macOnline = true }) {
    const provider = this.getProvider(providerId);
    if (!provider || !provider.enabled) {
      return { ok: false, code: 'provider_unavailable', message: '所选模型供应商未启用或不存在。' };
    }
    if (provider.host_scope === 'mac_only' && executionTarget === 'remote_server') {
      return {
        ok: false,
        code: 'waiting_mac_online',
        message: '所选连接为本机 ChatGPT 订阅，严禁复制到服务器。请等待 Mac 上线执行主 Agent，或手动切换至服务器侧已配置的 API Key 连接。',
        alternatives: this.listProviders().filter((p) => p.enabled && p.host_scope !== 'mac_only' && p.id !== providerId)
      };
    }
    if (provider.host_scope === 'mac_only' && !macOnline) {
      return {
        ok: false,
        code: 'waiting_mac_online',
        message: '当前所选为 Mac 本机订阅连接，Mac 当前离线，主 Agent 处于「等待 Mac 上线」状态。',
        alternatives: this.listProviders().filter((p) => p.enabled && p.host_scope !== 'mac_only')
      };
    }
    if (provider.status === 'quota_exhausted') {
      return {
        ok: false,
        code: 'quota_exhausted_no_silent_fallback',
        message: `供应商「${provider.name}」当前订阅额度已耗尽。系统禁止静默切换付费 API，请手动选择替代渠道后重试。`,
        alternatives: this.listProviders().filter((p) => p.enabled && p.id !== providerId && p.status !== 'quota_exhausted')
      };
    }
    return { ok: true, provider };
  }
}
