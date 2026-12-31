import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkbenchServer } from './workbench-fixture.mjs';
import { callMcpStreamableHttp } from '../src/executors/mcp-client.mjs';
import { runLiteratureSearch } from '../src/executors/academic-search.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('用例：真实 MCP stdio 子进程与 Streamable HTTP 协议握手、工具发现与调用、Skill 与文献去重', async () => {
  const dataDir = makeTempDir('wb-mcp-');
  const wb = createWorkbenchServer({ dataDir, port: 0 });

  // 1. 真实本地 stdio MCP 子进程服务端脚本
  const stdioServerPath = path.join(dataDir, 'mock_mcp_stdio.mjs');
  fs.writeFileSync(stdioServerPath, `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.id === undefined) return;
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26', serverInfo: { name: 'local-bib-mcp', version: '1.0.0' }, capabilities: { tools: {} } } }) + '\\n');
  } else if (req.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { tools: [{ name: 'count_citations', description: '统计引用条数', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] } }) + '\\n');
  } else if (req.method === 'tools/call') {
    const count = (req.params.arguments?.text || '').split('@').length - 1;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text: 'citations=' + count }] } }) + '\\n');
  }
});
`);

  // 2. 进程内标准 Streamable HTTP MCP 处理器（兼容无网络沙盒环境）
  const mockStreamableFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    const hdrs = new Headers({ 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess_demo_1' });
    if (body.id === undefined) {
      return new Response(null, { status: 202, headers: hdrs });
    }
    if (body.method === 'initialize') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', serverInfo: { name: 'http-metrics-mcp', version: '1.0.0' }, capabilities: { tools: {} } } }), { status: 200, headers: hdrs });
    }
    if (body.method === 'tools/list') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'compute_delta', description: '计算指标差值' }] } }), { status: 200, headers: hdrs });
    }
    if (body.method === 'tools/call') {
      const { a, b } = body.params.arguments;
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: String(Number((a - b).toFixed(3))) }] } }), { status: 200, headers: hdrs });
    }
    return new Response('{}', { status: 404, headers: hdrs });
  };

  try {
    // 真实 stdio MCP 子进程握手 + 工具发现 + 工具调用
    const stdioExt = wb.extensionRegistry.installExtension({
      kind: 'mcp',
      scope: 'personal',
      name: '本地 BibTeX MCP',
      version: '1.0.0',
      run_location: 'local_mac',
      config: { transport: 'stdio', command: process.execPath, args: [stdioServerPath] }
    });
    const stdioRes = await wb.extensionRegistry.testOrInvokeExtension(stdioExt.id, {
      action: 'call',
      toolName: 'count_citations',
      toolArgs: { text: '@article{a,} @inproceedings{b,}' }
    });
    assert.equal(stdioRes.tools.length, 1);
    assert.equal(stdioRes.callResult.content[0].text, 'citations=2');

    // Streamable HTTP MCP 握手 + Session 维持 + 工具发现 + 工具调用
    const httpRes = await callMcpStreamableHttp({
      url: 'https://mcp.example.invalid/mcp',
      action: 'call',
      toolName: 'compute_delta',
      toolArgs: { a: 3.92, b: 1.41 },
      fetchImpl: mockStreamableFetch
    });
    assert.equal(httpRes.sessionId, 'sess_demo_1');
    assert.equal(httpRes.tools[0].name, 'compute_delta');
    assert.equal(httpRes.callResult.content[0].text, '2.51');

    // 跨端可见性：仅安装在 Mac 的工具在 Mac 离线时，Web 端必须标明原因
    const webExts = wb.extensionRegistry.listExtensions({ viewerMachine: 'web', macOnline: false });
    const stdioView = webExts.find((e) => e.id === stdioExt.id);
    assert.equal(stdioView.effectiveStatus, 'unavailable');
    assert.ok(stdioView.unavailableReason.includes('Mac 离线'));

    // 自有 Skill 导入预览 + 版本固定 + 软卸载保留历史引用
    const customSkillDir = path.join(dataDir, 'my-custom-skill');
    fs.mkdirSync(customSkillDir, { recursive: true });
    fs.writeFileSync(path.join(customSkillDir, 'SKILL.md'), `---\nname: my-ablation-helper\ndescription: 自定义消融分析技能\nversion: 1.2.0\n---\n# 指南\n按种子汇总均值与标准差。\n`);
    const preview = wb.extensionRegistry.previewExtension({ kind: 'skill', source_type: 'local_dir', source_uri: customSkillDir });
    assert.equal(preview.previewOk, true);
    assert.equal(preview.permissions.canApproveStage, false);

    const skillExt = wb.extensionRegistry.installExtension({ kind: 'skill', scope: 'project', source_type: 'local_dir', source_uri: customSkillDir });
    const skillCheck = await wb.extensionRegistry.testOrInvokeExtension(skillExt.id);
    assert.equal(skillCheck.ok, true);
    assert.equal(skillCheck.pinnedVersion, '1.2.0');

    const uninst = wb.extensionRegistry.uninstallExtension(skillExt.id);
    assert.equal(uninst.historyPreserved, true);

    // BibTeX + RIS 文献解析与去重
    const lit = await runLiteratureSearch({
      query: '',
      sources: [],
      bibtexText: `
        @inproceedings{smith2025, title={Temporal Fusion for Crop Residue}, author={Smith, A. and Li, B.}, year={2025}, booktitle={CVPR}, doi={10.1000/crop.1}}
        @inproceedings{smith2025dup, title={Temporal Fusion for Crop Residue}, author={Smith, A.}, year={2025}, doi={10.1000/crop.1}}
      `,
      risText: `TY  - JOUR\nTI  - Cache Admission under Scan Workloads\nAU  - Chen, X.\nPY  - 2024\nDO  - 10.1000/cache.2\nER  - `
    });
    assert.equal(lit.totalRaw, 3);
    assert.equal(lit.duplicateRemoved, 1);
    assert.equal(lit.papers.length, 2);
  } finally {
    await wb.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('阶段实际调用 MCP，产物可审阅，取消本机脚本后不产生候选', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-stage-tools-'));
  const wb = createWorkbenchServer({dataDir, port:0});
  try {
    const {project} = wb.agentEngine.createProject({title:'图算法',direction:'复核计数',mode:'local'});
    const program = path.join(dataDir, 'count.mjs');
    fs.writeFileSync(program, `import readline from 'node:readline';
      for await (const line of readline.createInterface({input:process.stdin})) {
        const msg = JSON.parse(line); if (!msg.id) continue;
        let result = {};
        if (msg.method === 'initialize') result = {protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'test',version:'1'}};
        if (msg.method === 'tools/list') result = {tools:[{name:'count',inputSchema:{type:'object'}}]};
        if (msg.method === 'tools/call') result = {content:[{type:'text',text:String(msg.params.arguments.nodes.length)}]};
        console.log(JSON.stringify({jsonrpc:'2.0',id:msg.id,result}));
      }`);
    const ext = wb.extensionRegistry.installExtension({name:'图计数', kind:'mcp', config:{command:process.execPath,args:[program]}});
    const opts = {projectId:project.id, stageKey:'05_experiment', userInstruction:'统计输入节点'};
    const result = await wb.agentEngine.runStage({...opts,mcpCall:{extensionId:ext.id,toolName:'count',arguments:{nodes:[1,2,3]}}});
    assert.equal(result.ok,true);
    const manifest = JSON.parse(fs.readFileSync(result.manifestPath));
    const output = JSON.parse(fs.readFileSync(path.join(project.workspace_path,manifest.artifacts[0].path)));
    assert.equal(output.result.content[0].text,'3');
    const job = wb.agentEngine.runStage({...opts,scriptExecution:{command:process.execPath,args:['-e','setTimeout(()=>{}, 15000)']}});
    const active = wb.agentEngine.getProject(project.id).runs.find(r=>r.status === 'running');
    assert.ok(wb.agentEngine.cancelRun(project.id,active.id).ok);
    assert.equal((await job).status,'cancelled');
    assert.equal(wb.agentEngine.getProject(project.id).candidates.length,1);
  } finally { await wb.stop(); fs.rmSync(dataDir,{recursive:true,force:true}); }
});
