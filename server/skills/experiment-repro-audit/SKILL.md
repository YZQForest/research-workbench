---
name: experiment-repro-audit
description: 在大规模训练前与消融验证阶段审查数据划分泄漏、随机种子、基线公平性与指标复算口径。
version: 1.0.0
compatibility: codex,claude-code,generic-llm
license: MIT
---
# 实验可复现性与公平性审计

1. 核验训练/验证/测试划分是否严格按独立批次或时间隔离，防止数据泄漏。
2. 核验所有对比方法是否使用相同评测脚本、相同输入约束与可复算随机种子。
3. 对任何退化或失败案例单独记录条件与误差原因，不隐藏异常结果。
