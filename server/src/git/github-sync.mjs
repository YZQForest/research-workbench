import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';

const execFileAsync = promisify(execFile);

const SENSITIVE_PATTERNS = [
  /^\.env(\..+)?$/i,
  /\.pem$/i,
  /\.key$/i,
  /id_rsa/i,
  /id_ed25519/i,
  /credentials\.json$/i,
  /secrets\.json$/i
];

/**
 * GitHub 集成模块：
 * - 审核通过与推送 GitHub 严格分离（除非课题显式开启 auto_push_github）
 * - 推送前扫描敏感文件与超大文件（默认 > 25MB），防止密钥和未选大文件被意外推送
 * - 支持 gh CLI 列出有权限的个人/组织仓库、拉取、推送、创建私有仓库与创建 PR
 */
export class GitHubSync {
  async checkAuthStatus() {
    try {
      const { stdout } = await execFileAsync('gh', ['auth', 'status'], { timeout: 8000 });
      return { authenticated: true, detail: stdout.trim() };
    } catch (err) {
      return {
        authenticated: false,
        detail: (err.stderr || err.message || '').toString().trim(),
        guidance: '请在终端执行 `gh auth login` 完成 GitHub 授权，或在环境变量设置 GITHUB_TOKEN。'
      };
    }
  }

  async listAccessibleRepos(limit = 20) {
    try {
      const { stdout } = await execFileAsync(
        'gh',
        ['repo', 'list', '--limit', String(limit), '--json', 'nameWithOwner,isPrivate,defaultBranchRef,url'],
        { timeout: 10000 }
      );
      return { ok: true, repos: JSON.parse(stdout) };
    } catch (err) {
      return { ok: false, repos: [], error: (err.stderr || err.message || '').toString().trim() };
    }
  }

  scanBeforePush(repoPath, { maxFileBytes = 25 * 1024 * 1024 } = {}) {
    const blockedSensitive = [];
    const oversizedFiles = [];

    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        const rel = path.relative(repoPath, full);
        if (entry.isDirectory()) {
          walk(full);
        } else {
          if (SENSITIVE_PATTERNS.some((re) => re.test(entry.name) || re.test(rel))) {
            blockedSensitive.push(rel);
          }
          const st = fs.statSync(full);
          if (st.size > maxFileBytes) {
            oversizedFiles.push({ path: rel, sizeBytes: st.size });
          }
        }
      }
    };

    if (fs.existsSync(repoPath)) walk(repoPath);
    return {
      safeToPush: blockedSensitive.length === 0 && oversizedFiles.length === 0,
      blockedSensitive,
      oversizedFiles
    };
  }

  async pushProject(repoPath, { remote = 'origin', branch = 'main', allowLarge = false } = {}) {
    const scan = this.scanBeforePush(repoPath);
    if (scan.blockedSensitive.length > 0) {
      return {
        ok: false,
        blocked: true,
        reason: 'sensitive_files_detected',
        blockedSensitive: scan.blockedSensitive,
        message: `已拦截推送：检测到疑似敏感凭据文件（${scan.blockedSensitive.join(', ')}），请移除或加入 .gitignore 后再试。`
      };
    }
    if (scan.oversizedFiles.length > 0 && !allowLarge) {
      return {
        ok: false,
        blocked: true,
        reason: 'oversized_files_detected',
        oversizedFiles: scan.oversizedFiles,
        message: '已拦截推送：检测到未勾选的大型文件（>25MB），建议放入数据盘或 Git LFS，避免误推送。'
      };
    }

    try {
      const { stdout, stderr } = await execFileAsync('git', ['push', remote, branch], {
        cwd: repoPath,
        timeout: 20000
      });
      return { ok: true, output: (stdout || stderr || '推送成功').trim() };
    } catch (err) {
      return { ok: false, error: (err.stderr || err.message || '').toString().trim() };
    }
  }

  async createPrivateRepo(repoPath, repoName) {
    try {
      const { stdout } = await execFileAsync(
        'gh',
        ['repo', 'create', repoName, '--private', '--source', repoPath, '--remote', 'origin'],
        { timeout: 15000 }
      );
      return { ok: true, url: stdout.trim() };
    } catch (err) {
      return { ok: false, error: (err.stderr || err.message || '').toString().trim() };
    }
  }
}
