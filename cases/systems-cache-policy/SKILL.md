---
name: systems-cache-policy-eval
description: 在相同访问轨迹下对比不同缓存淘汰策略的命中率、平均/P95 延迟与吞吐量。
version: 1.0.0
compatibility: codex,claude-code,generic-llm
license: MIT
---
# 缓存策略系统评测规范

1. 所有对比策略必须在完全相同的访问轨迹、相同缓存容量和统一延迟模型下运行。
2. 同时报告命中率、平均延迟、P95 延迟与吞吐量，避免仅报单一指标掩盖尾延迟退化。
3. 审稿人要求测试不同缓存容量时，通过参数 `--capacity` 发起定向补实验并保留原容量运行记录。
