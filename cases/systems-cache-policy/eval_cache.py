#!/usr/bin/env python3
"""
计算机系统领域通用性验证脚本：缓存淘汰策略对比
在同一访问轨迹下比较：1) LRU  2) Frequency-Guarded TinyLFU (抗扫描污染)
输出：命中率（Hit Rate）、平均延迟（ms）、P95 延迟（ms）与吞吐量（ops/s）。
"""
import argparse
import json
from collections import OrderedDict, Counter
from pathlib import Path


def simulate_lru(requests, capacity, hit_ms, miss_ms):
    cache = OrderedDict()
    latencies = []
    hits = 0
    for key in requests:
        if key in cache:
            hits += 1
            cache.move_to_end(key)
            latencies.append(hit_ms)
        else:
            if len(cache) >= capacity:
                cache.popitem(last=False)
            cache[key] = True
            latencies.append(miss_ms)
    return summarize("lru", hits, len(requests), latencies)


def simulate_tinylfu(requests, capacity, hit_ms, miss_ms):
    cache = OrderedDict()
    freq = Counter()
    latencies = []
    hits = 0
    for key in requests:
        freq[key] += 1
        if key in cache:
            hits += 1
            cache.move_to_end(key)
            latencies.append(hit_ms)
        else:
            latencies.append(miss_ms)
            if len(cache) < capacity:
                cache[key] = True
            else:
                victim = next(iter(cache))
                if freq[key] >= freq[victim]:
                    cache.popitem(last=False)
                    cache[key] = True
    return summarize("frequency_guarded_tinylfu", hits, len(requests), latencies)


def summarize(policy, hits, total, latencies):
    sorted_lat = sorted(latencies)
    p95_idx = min(len(sorted_lat) - 1, int(0.95 * len(sorted_lat)))
    total_ms = sum(latencies)
    return {
        "policy": policy,
        "requests": total,
        "hits": hits,
        "hit_rate": round(hits / total, 4),
        "avg_latency_ms": round(total_ms / total, 3),
        "p95_latency_ms": round(sorted_lat[p95_idx], 3),
        "throughput_ops_per_sec": round(total / (total_ms / 1000.0), 1),
    }


def evaluate(trace_path: Path, capacity_override: int = 0):
    data = json.loads(trace_path.read_text(encoding="utf-8"))
    cap = capacity_override if capacity_override > 0 else data["capacity"]
    reqs = data["requests"]
    hit_ms = data["hit_latency_ms"]
    miss_ms = data["miss_latency_ms"]
    return {
        "case": "systems-cache-policy",
        "dataset": data["dataset_name"],
        "data_origin": data["data_origin"],
        "capacity": cap,
        "results": {
            "lru": simulate_lru(reqs, cap, hit_ms, miss_ms),
            "tinylfu": simulate_tinylfu(reqs, cap, hit_ms, miss_ms),
        },
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--trace", default=str(Path(__file__).parent / "dataset" / "trace.json"))
    parser.add_argument("--capacity", type=int, default=0)
    args = parser.parse_args()
    print(json.dumps(evaluate(Path(args.trace), args.capacity), ensure_ascii=False, indent=2))
