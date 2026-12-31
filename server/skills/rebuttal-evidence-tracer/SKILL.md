---
name: rebuttal-evidence-tracer
description: 将审稿意见逐条映射至原始实验运行、聚合脚本、补实验任务与论文修订位置，生成克制准确的回复信。
version: 1.0.0
compatibility: codex,claude-code,generic-llm
license: MIT
---
# 返修证据追溯与回复信生成

1. 严格遵守三道门禁：不编造数据、不过度承诺未批准修改、全覆盖每条审稿意见。
2. 对已有证据可回应的意见，直接引用原始 Run ID 与图表编号；需补实验的意见生成独立补跑任务。
3. 保持原投稿版快照只读，所有修订在独立分支与新版本中完成。
