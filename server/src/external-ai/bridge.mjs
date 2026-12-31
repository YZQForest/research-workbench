import fs from 'node:fs';
import { STAGE_DESKS, stageDesk } from '../workflow/stage-actions.mjs';
import path from 'node:path';
import { newId, nowIso } from '../db.mjs';
import { FUNCTION_TEMPLATES } from '../workflow/prompts.mjs';
import { atomicWriteFile } from '../workflow/workspace-files.mjs';

/**
 * 「问其他 AI」模块：
 * - 仅带出用户显式选中的文件/段落，严禁混入内部系统提示词、密钥或未选材料
 * - 生成可预览、可编辑提问稿供用户发往 Gemini / Kimi / Claude 等外部服务
 * - 支持粘贴、上传或 Mac 屏幕选区回读，保存问答原文、分段、校对与部分采纳记录
 */
export class ExternalAIBridge {
  constructor(db) {
    this.db = db;
  }

  draftPrompt({ project, stageKey, stageName, candidateId = '', intent, targetService = 'Gemini', selectedFiles = [], userQuestion = '' }) {
    intent ||= STAGE_DESKS[stageKey] ? stageDesk(stageKey).intent : 'freeform';
    const excerpts = [];
    for (const f of selectedFiles) {
      if (f.content) {
        excerpts.push(`### 文件/选段：${f.label || f.path}\n${this.redactSecrets(f.content)}`);

      } else if (f.path && project.workspace_path) {
        const root = fs.realpathSync(project.workspace_path);
        const file = fs.realpathSync(path.resolve(root,f.path));
        if (file.startsWith(root + path.sep) && fs.statSync(file).isFile()) {
          const fd = fs.openSync(file,'r');
          try {
            const sample = Buffer.alloc(16000);
            const bytes = fs.readSync(fd,sample,0,sample.length,0);
            excerpts.push('### 文件：' + path.basename(file) + '\n' + this.redactSecrets(sample.toString('utf8',0,bytes).slice(0,4000)));
          } finally { fs.closeSync(fd); }
        }
      }
    }

    const promptText = FUNCTION_TEMPLATES.ask_external_ai.buildExternalDraft({
      intent,
      stageName,
      projectTitle: project.title,
      selectedContext: excerpts.join('\n\n'),
      userQuestion:this.redactSecrets(userQuestion)
    });

    const id = newId('extai');
    const now = nowIso();
    this.db.db.prepare(`
      INSERT INTO external_ai_sessions (
        id, project_id, stage_key, candidate_id, intent, target_service,
        included_files_json, prompt_text, response_text, capture_method, adopted_items_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', 'pending', '[]', ?)
    `).run(
      id,
      project.id,
      stageKey,
      candidateId,
      intent,
      targetService,
      JSON.stringify(selectedFiles.map((f) => f.label || f.path)),
      promptText,
      now
    );

    return this.getSession(id);
  }

  recordResponse(sessionId, { responseText, captureMethod = 'paste', adoptedItems = [], workspacePath = '' }) {
    const existing = this.getSession(sessionId);
    if (!existing) throw new Error(`未找到外部 AI 会话: ${sessionId}`);

    const segments = this.segmentLongResponse(responseText);
    this.db.db.prepare(`
      UPDATE external_ai_sessions
      SET response_text = ?, capture_method = ?, adopted_items_json = ?
      WHERE id = ?
    `).run(responseText, captureMethod, JSON.stringify(adoptedItems), sessionId);

    if (workspacePath) {
      const outPath = path.join(workspacePath, 'external_ai', `${sessionId}.md`);
      atomicWriteFile(outPath, [
        `# 外部 AI 咨询记录（${existing.target_service}）`,
        `- **会话编号**：\`${sessionId}\``,
        `- **阶段**：\`${existing.stage_key}\``,
        `- **绑定候选版本**：\`${existing.candidate_id || '无'}\``,
        `- **回读方式**：${captureMethod}`,
        `- **处理状态**：待审核外部研究材料（未自动生效）`,
        ``,
        `## 提问原文`,
        existing.prompt_text,
        ``,
        `## 回答原文`,
        responseText,
        ``,
        `## 用户部分采纳条目`,
        ...(adoptedItems.length ? adoptedItems.map((it, i) => `${i + 1}. ${it}`) : ['- 尚未采纳'])
      ].join('\n') + '\n');
    }

    return { ...this.getSession(sessionId), segments };
  }

  segmentLongResponse(text) {
    if (!text) return [];
    const blocks = text.split(/\n{2,}/).filter((b) => b.trim());
    return blocks.map((b, idx) => ({
      index: idx + 1,
      text: b,
      hasCodeBlock: /```/.test(b),
      hasFormula: /\$\$|\\\[|\\\(/.test(b)
    }));
  }

  redactSecrets(text) {
    return String(text)
      .replace(/sk-[a-zA-Z0-9_-]{16,}/g, '[REDACTED_API_KEY]')
      .replace(/ghp_[a-zA-Z0-9]{20,}/g, '[REDACTED_GITHUB_TOKEN]')
      .replace(/(OPENAI_API_KEY|ANTHROPIC_API_KEY|GITHUB_TOKEN|WORKBENCH_AUTH_TOKEN)\s*=\s*\S+/g, '$1=[REDACTED]');
  }

  getSession(id) {
    const r = this.db.db.prepare('SELECT * FROM external_ai_sessions WHERE id = ?').get(id);
    if (!r) return null;
    return {
      ...r,
      includedFiles: JSON.parse(r.included_files_json || '[]'),
      adoptedItems: JSON.parse(r.adopted_items_json || '[]')
    };
  }

  listSessions(projectId, stageKey) {
    const rows = stageKey
      ? this.db.db.prepare('SELECT * FROM external_ai_sessions WHERE project_id = ? AND stage_key = ? ORDER BY created_at DESC').all(projectId, stageKey)
      : this.db.db.prepare('SELECT * FROM external_ai_sessions WHERE project_id = ? ORDER BY created_at DESC').all(projectId);
    return rows.map((r) => ({
      ...r,
      includedFiles: JSON.parse(r.included_files_json || '[]'),
      adoptedItems: JSON.parse(r.adopted_items_json || '[]')
    }));
  }
}
