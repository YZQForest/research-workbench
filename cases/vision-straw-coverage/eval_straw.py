#!/usr/bin/env python3
"""
视觉领域通用性验证脚本：秸秆覆盖率估计
比较：1) 单帧估计 (Single-Frame)  2) 简单滑动平均 (Sliding Avg, w=3)  3) 质量自适应时序融合 (Quality-Adaptive Fusion)
按拍摄批次划分评测，主指标：覆盖率绝对误差 MAE（百分点）。
"""
import argparse
import json
import math
from pathlib import Path


def evaluate(dataset_path: Path, window: int = 3, quality_power: float = 2.0):
    data = json.loads(dataset_path.read_text(encoding="utf-8"))
    errors = {"single_frame": [], "sliding_avg": [], "quality_adaptive": []}
    per_batch = {}

    for batch in data["batches"]:
        if batch.get("split") != "test":
            continue
        frames = batch["frames"]
        b_err = {"single_frame": [], "sliding_avg": [], "quality_adaptive": []}
        for i, f in enumerate(frames):
            gt = f["gt_pct"]
            # 1. 单帧估计
            pred_single = f["single_pred_pct"]
            # 2. 简单滑动平均
            win = frames[max(0, i - window + 1): i + 1]
            pred_avg = sum(x["single_pred_pct"] for x in win) / len(win)
            # 3. 质量自适应时序融合（按质量分数幂次加权）
            weights = [max(0.01, x["quality"]) ** quality_power for x in win]
            pred_qa = sum(x["single_pred_pct"] * w for x, w in zip(win, weights)) / sum(weights)

            for k, pred in [
                ("single_frame", pred_single),
                ("sliding_avg", pred_avg),
                ("quality_adaptive", pred_qa),
            ]:
                ae = abs(pred - gt)
                errors[k].append(ae)
                b_err[k].append(ae)

        per_batch[batch["batch_id"]] = {
            k: round(sum(v) / len(v), 3) for k, v in b_err.items()
        }

    summary = {}
    for k, vals in errors.items():
        mae = sum(vals) / len(vals)
        std = math.sqrt(sum((v - mae) ** 2 for v in vals) / len(vals))
        summary[k] = {"mae_pct_points": round(mae, 3), "std_pct_points": round(std, 3), "n_frames": len(vals)}

    return {
        "case": "vision-straw-coverage",
        "dataset": data["dataset_name"],
        "data_origin": data["data_origin"],
        "split_rule": data["split_rule"],
        "hyperparams": {"window": window, "quality_power": quality_power},
        "summary": summary,
        "per_batch_mae_pct_points": per_batch,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dataset", default=str(Path(__file__).parent / "dataset" / "batches.json"))
    parser.add_argument("--window", type=int, default=3)
    parser.add_argument("--quality-power", type=float, default=2.0)
    args = parser.parse_args()
    print(json.dumps(evaluate(Path(args.dataset), args.window, args.quality_power), ensure_ascii=False, indent=2))
