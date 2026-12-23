"""Median, lowest and highest of repeated runs. Usage: python summarize_performance.py RUNS.jsonl OUT.json"""
import json, statistics, sys
runs = {}
for line in open(sys.argv[1]):
    r = json.loads(line)
    runs.setdefault((r["seconds"], r["bytes"]), []).append(r)
out = []
for (seconds, size), rs in runs.items():
    row = {"seconds": seconds, "bytes": size, "runs": len(rs)}
    for k in ("sealMs", "openMs", "wrongPasswordMs", "peakMiB"):
        v = [r[k] for r in rs]
        row[k] = {"median": statistics.median(v), "min": min(v), "max": max(v)}
    out.append(row)
open(sys.argv[2], "w").write(json.dumps(out, indent=1) + "\n")
