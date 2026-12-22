"""Download the pinned corpus, verify it, and cut covers into WAV files.

Usage: python prepare_corpus.py WORKDIR
Writes WORKDIR/in/*.wav and WORKDIR/covers.json. Needs curl, dpkg-deb, ffmpeg.
"""
import hashlib, json, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
SECONDS = 10          # length of each cover
MIN_SECONDS = 1.0     # shorter recordings are left out
SPEECH_FILES = 200    # of 568; picked by hash order, not by content


def sha256(path):
    return hashlib.file_digest(open(path, "rb"), "sha256").hexdigest()


def fetch(work, spec, pkg):
    deb = work / "debs" / pkg["path"].rsplit("/", 1)[1]
    if not deb.exists() or sha256(deb) != pkg["sha256"]:
        subprocess.run(["curl", "-fsS", "-o", deb, spec["mirror"] + pkg["path"]], check=True)
    if sha256(deb) != pkg["sha256"]:
        raise SystemExit(f"checksum mismatch: {deb}")
    out = work / "src" / pkg["name"]
    if not out.exists():
        subprocess.run(["dpkg-deb", "-x", deb, out], check=True)
    return out


def probe(path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
         "stream=codec_name,sample_rate,channels,bits_per_raw_sample,bits_per_sample:format=duration",
         "-of", "json", path], capture_output=True, text=True).stdout
    info = json.loads(out)
    if not info.get("streams"):
        return None
    s = info["streams"][0]
    raw = s.get("bits_per_raw_sample")
    bits = int(raw if raw and raw != "N/A" else s.get("bits_per_sample", 0))
    return {"codec": s["codec_name"], "rate": int(s["sample_rate"]), "channels": int(s["channels"]),
            "bits": bits, "seconds": float(info["format"].get("duration", 0))}


def order(path, root):
    return hashlib.sha256(str(path.relative_to(root)).encode()).hexdigest()


def main():
    work = Path(sys.argv[1]).resolve()
    for d in ("debs", "src", "in"):
        (work / d).mkdir(parents=True, exist_ok=True)
    spec = json.loads((HERE / "corpus.json").read_text())
    with ThreadPoolExecutor(4) as pool:
        roots = dict(zip([p["name"] for p in spec["packages"]],
                         pool.map(lambda p: fetch(work, spec, p), spec["packages"])))

    jobs = []  # (class, group, source, start, codec)
    for name in ("sonic-pi-samples", "hydrogen-drumkits"):
        root = roots[name]
        files = sorted(p for p in root.rglob("*") if p.suffix.lower() in (".wav", ".flac", ".aiff"))
        with ThreadPoolExecutor(8) as pool:
            infos = list(pool.map(probe, files))
        for f, i in zip(files, infos):
            if not i or i["seconds"] < MIN_SECONDS or i["bits"] not in (16, 24):
                continue
            # Samples of one drum kit share a recording chain, so a kit is one group.
            group = f"{name}/{f.parent.name}" if name.startswith("hydrogen") else f"{name}/{f.stem}"
            if i["bits"] == 16:
                jobs.append(("lossless16", group, f, 0, "pcm_s16le", []))
            else:
                jobs.append(("reduced24", group, f, 0, "pcm_s24le", []))
    root = roots["wesnoth-1.16-music"]
    for f in sorted(root.rglob("*.ogg")):
        total = probe(f)["seconds"]
        for k, frac in enumerate((0.2, 0.5, 0.8)):
            if total * frac + SECONDS <= total:
                jobs.append(("lossydecoded", f"wesnoth/{f.stem}", f, round(total * frac, 2), "pcm_f32le", []))
    root = roots["asterisk-core-sounds-en-wav"]
    speech = [f for f in root.rglob("*.wav") if probe(f)["seconds"] >= 2 * MIN_SECONDS]
    speech.sort(key=lambda f: order(f, root))
    for f in speech[:SPEECH_FILES]:
        g = f"asterisk/{f.stem}"
        jobs.append(("speech8k", g, f, 0, "pcm_s16le", []))
        # Derived classes: made here to test covers whose lowest bits are not noisy.
        jobs.append(("derived8bit", g, f, 0, "pcm_u8", []))
    for f in sorted(roots["sonic-pi-samples"].rglob("*.flac")):
        i = probe(f)
        if i["seconds"] >= MIN_SECONDS and i["bits"] == 16:
            jobs.append(("derivedsilence", f"sonic-pi-samples/{f.stem}", f, 0, "pcm_s16le",
                         ["-af", "adelay=1000:all=1"]))
    for cls, group, f, *_ in [j for j in jobs if j[0] == "lossless16"]:
        jobs.append(("veryshort", group, f, 0, "pcm_s16le", ["-af", "atrim=end=0.25"]))

    def cut(job):
        n, (cls, group, src, start, codec, extra) = job
        cid = f"{cls}-{n:04d}"
        dst = work / "in" / f"{cid}.wav"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-bitexact", "-ss", str(start), "-i", src,
                        "-map", "0:a:0", *extra, "-t", str(SECONDS), "-map_metadata", "-1",
                        "-c:a", codec, dst], check=True)
        return {"id": cid, "class": cls, "group": group, "source": src.name, "start": start}, sha256(dst)

    with ThreadPoolExecutor(8) as pool:
        done = list(pool.map(cut, enumerate(jobs)))
    seen, covers = set(), []
    for cover, digest in done:
        if (cover["class"], digest) in seen:   # the drum kits contain duplicate recordings
            continue
        seen.add((cover["class"], digest))
        covers.append(cover)
    (work / "covers.json").write_text(json.dumps(covers, indent=1))
    counts = {}
    for c in covers:
        counts.setdefault(c["class"], [0, set()])
        counts[c["class"]][0] += 1
        counts[c["class"]][1].add(c["group"])
    print({k: {"covers": n, "groups": len(g)} for k, (n, g) in counts.items()}, "duplicates dropped:", len(done) - len(covers))


main()
