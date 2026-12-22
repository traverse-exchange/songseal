"""How much does sealing change the audio? Compares each cover with its sealed copies.

Usage: python fidelity.py WORKDIR OUT.json
"""
import json, sys
from pathlib import Path
import numpy as np

CONDITIONS = ["v4-100B", "v4-1000B", "v4-10pct", "v4-50pct", "v2-100B"]


def compare(x, y, block):
    """x: cover, y: sealed, block: samples in 50 ms."""
    d = y.astype(float) - x
    noise, power = float(np.mean(d * d)), float(np.mean(x.astype(float) ** 2))
    k = len(x) // block
    sig = (x[:k * block].astype(float).reshape(k, block) ** 2).mean(1)
    err = (d[:k * block].reshape(k, block) ** 2).mean(1)
    both = (sig > 0) & (err > 0)
    return {
        "snr_db": 10 * np.log10(power / noise) if noise and power else None,
        "noise_dbfs": 10 * np.log10(noise / 32768.0**2) if noise else None,
        "max_step": float(np.abs(d).max()),
        "changed_pct": 100 * float(np.mean(d != 0)),
        "worst_50ms_snr_db": float((10 * np.log10(sig[both] / err[both])).min()) if both.any() else None,
        "silence_changed": bool((err[sig == 0] > 0).any()) if (sig == 0).any() else None,
    }


def main():
    work = Path(sys.argv[1])
    meta = {m["id"]: m for f in work.glob("meta-*.json") for m in json.loads(f.read_text())}
    out = {}
    for cover in json.loads((work / "covers.json").read_text()):
        m = meta[cover["id"]]
        x = np.fromfile(work / "pcm" / f"{cover['id']}.i16", "<i2")
        for cond in m["conditions"]:
            bits = np.unpackbits(np.fromfile(work / "lsb" / f"{cover['id']}.{cond}.bin", np.uint8))[:len(x)]
            r = compare(x, (x & ~1) | bits.astype(np.int16), int(m["rate"] * 0.05) * m["channels"])
            out.setdefault(cover["class"], {}).setdefault(cond, []).append(r)
    spread = lambda rows, key: [round(float(v), 2) for v in np.percentile([r[key] for r in rows if r[key] is not None], [0, 50, 100])]
    result = {}
    for cls, conds in out.items():
        result[cls] = {}
        for cond in CONDITIONS:
            rows = conds.get(cond)
            if not rows:
                continue
            silent = [r["silence_changed"] for r in rows if r["silence_changed"] is not None]
            result[cls][cond] = {"clips": len(rows), "max_step": max(r["max_step"] for r in rows),
                                 **{f"{k}_min_median_max": spread(rows, k) for k in ("snr_db", "noise_dbfs", "changed_pct", "worst_50ms_snr_db")},
                                 "clips_with_silent_50ms": len(silent), "of_those_silence_changed": sum(silent)}
    Path(sys.argv[2]).write_text(json.dumps(result, indent=1) + "\n")


main()
