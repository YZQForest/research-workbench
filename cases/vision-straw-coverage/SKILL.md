---
name: vision-straw-coverage-eval
description: 按拍摄批次划分评测秸秆覆盖率估计方法（单帧、滑动平均、质量自适应时序融合），主指标为覆盖率绝对误差（百分点）。
version: 1.0.0
compatibility: codex,claude-code,generic-llm
license: MIT
---
# 秸秆覆盖率视觉评测规范

1. 严禁按帧随机划分训练与测试集，必须按独立拍摄批次（capture batch）严格隔离。
2. 主指标为覆盖率绝对误差 MAE（百分点），同时报告各测试批次误差与标准差。
3. 若修改窗口长度或质量加权指数，需作为独立 Run ID 记录并绑定至对应表格单元格。
