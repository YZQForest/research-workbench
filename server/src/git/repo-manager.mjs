import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function runGit(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

export class ProjectGitManager {
  constructor(repoPath) {
    this.repoPath = repoPath;
  }

  isGitRepo() {
    return fs.existsSync(path.join(this.repoPath, '.git'));
  }

  initOrAttach({ preserveHistory = true } = {}) {
    fs.mkdirSync(this.repoPath, { recursive: true });
    if (this.isGitRepo() && preserveHistory) {
      return {
        mode: 'attached_existing',
        branch: this.getCurrentBranch(),
        commitCount: this.getCommitCount()
      };
    }
    runGit(this.repoPath, ['init', '-b', 'main']);
    try {
      runGit(this.repoPath, ['config', 'user.name']);
    } catch {
      runGit(this.repoPath, ['config', 'user.name', 'Research Workbench']);
      runGit(this.repoPath, ['config', 'user.email', 'workbench@local.invalid']);
    }
    return {
      mode: 'initialized_new',
      branch: 'main',
      commitCount: 0
    };
  }

  getCurrentBranch() {
    try {
      return runGit(this.repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']);
    } catch {
      return 'main';
    }
  }

  getHeadCommit() {
    try {
      return runGit(this.repoPath, ['rev-parse', 'HEAD']);
    } catch {
      return '';
    }
  }

  getCommitCount() {
    try {
      return Number(runGit(this.repoPath, ['rev-list', '--count', 'HEAD'])) || 0;
    } catch {
      return 0;
    }
  }

  getDirtyFiles() {
    if (!this.isGitRepo()) return [];
    const out = runGit(this.repoPath, ['status', '--porcelain']);
    if (!out) return [];
    return out.split('\n').filter(Boolean).map((line) => ({
      status: line.slice(0, 2).trim(),
      path: line.slice(3).trim()
    }));
  }

  /**
   * 仅暂存工作区受控路径（如 stages/、evidence/、snapshots/），绝不误提交未追踪的敏感配置或用户未提交修改。
   */
  commitScopedPaths(pathsToStage, message) {
    if (!this.isGitRepo()) this.initOrAttach();
    const existing = pathsToStage.filter((p) => {
      const abs = path.isAbsolute(p) ? p : path.join(this.repoPath, p);
      return fs.existsSync(abs);
    });
    if (existing.length === 0) {
      return { committed: false, commit: this.getHeadCommit(), reason: 'no_matching_paths' };
    }
    const relPaths = existing.map((p) => (path.isAbsolute(p) ? path.relative(this.repoPath, p) : p));
    runGit(this.repoPath, ['add', '--', ...relPaths]);
    const staged = runGit(this.repoPath, ['diff', '--cached', '--name-only', '--', ...relPaths]);
    if (!staged) {
      return { committed: false, commit: this.getHeadCommit(), reason: 'no_changes' };
    }
    runGit(this.repoPath, ['commit', '--only', '-m', message, '--', ...relPaths]);
    return { committed: true, commit: this.getHeadCommit() };
  }

  createTag(tagName, message) {
    if (!this.isGitRepo() || !this.getHeadCommit()) return false;
    try {
      runGit(this.repoPath, ['tag', '-f', '-a', tagName, '-m', message]);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 从旧基线开分支时，先检测未提交的用户修改，避免覆盖。
   */
  branchFromCommit(branchName, baseCommit, { allowDirty = false } = {}) {
    const dirty = this.getDirtyFiles();
    if (dirty.length > 0 && !allowDirty) {
      return {
        ok: false,
        conflictProtection: true,
        dirtyFiles: dirty,
        guidance: '检测到工作区存在未提交的用户修改，已阻止切换分支以避免覆盖。请先提交或暂存您的修改后再开分支。'
      };
    }
    runGit(this.repoPath, ['checkout', '-b', branchName, baseCommit]);
    return { ok: true, branch: branchName, baseCommit };
  }

  diffBetweenCommits(commitA, commitB) {
    if (!commitA || !commitB) return '';
    try {
      return runGit(this.repoPath, ['diff', '--stat', commitA, commitB]);
    } catch {
      return '';
    }
  }

  listLog(limit = 20) {
    if (!this.isGitRepo() || this.getCommitCount() === 0) return [];
    const out = runGit(this.repoPath, ['log', `-n`, String(limit), '--pretty=format:%H|%an|%aI|%s']);
    return out.split('\n').filter(Boolean).map((line) => {
      const [hash, author, date, ...subject] = line.split('|');
      return { hash, author, date, subject: subject.join('|') };
    });
  }
}
