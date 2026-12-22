"""A second Songseal codec, written from SPECIFICATION.md. It shares no code with the app.

  python songseal_ref.py decode FILE.wav PASSWORD
  python songseal_ref.py encode IN.wav OUT.wav PASSWORD MESSAGE [SALT_HEX IV_HEX]
  python songseal_ref.py check REPO_ROOT          (frozen fixtures, v1 to v4)
"""
import hashlib, json, os, struct, sys, zlib
from pathlib import Path
import numpy as np
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ROUNDS = 600_000


def read_wav(path):
    b = Path(path).read_bytes()
    assert b[:4] == b"RIFF" and b[8:12] == b"WAVE", "not a WAV file"
    at, fmt = 12, None
    while at + 8 <= len(b):
        tag, size = b[at:at + 4], struct.unpack_from("<I", b, at + 4)[0]
        if tag == b"fmt ":
            fmt = struct.unpack_from("<HHIIHH", b, at + 8)
        if tag == b"data":
            assert fmt[0] in (1, 0xFFFE) and fmt[5] == 16, "need 16-bit PCM"
            return fmt[1], fmt[2], np.frombuffer(b[at + 8:at + 8 + size // 2 * 2], "<i2").copy()
        at += 8 + size + (size & 1)
    raise ValueError("no data chunk")


def write_wav(path, channels, rate, x):
    data = x.astype("<i2").tobytes()
    head = b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt " + struct.pack(
        "<IHHIIHH", 16, 1, channels, rate, rate * channels * 2, channels * 2, 16) + b"data" + struct.pack("<I", len(data))
    Path(path).write_bytes(head + data)


def seed(label, key=b""):
    return hashlib.sha256(label.encode() + key).digest()


def sha_draws(n, s):
    counter, limit = 0, (2**32 // n) * n
    while True:
        block = hashlib.sha256(s + counter.to_bytes(4, "big")).digest()
        counter += 1
        for v in struct.unpack(">8I", block):
            if v < limit:
                yield v % n


def mulberry_draws(n, s):
    M = 0xFFFFFFFF
    a = 0
    for b in s:
        a = ((a ^ b) * 0x9E3779B1) & M
    while True:
        a = (a + 0x6D2B79F5) & M
        t = ((a ^ (a >> 15)) * (1 | a)) & M
        t = ((t + (((t ^ (t >> 7)) * (61 | t)) & M)) & M) ^ t
        yield int(((t ^ (t >> 14)) & M) / 2**32 * n)


def positions(n, count, s, excluded=(), draws=sha_draws):
    if n == 0 or count + len(excluded) > n:
        raise ValueError("audio too short")
    taken, out = set(excluded), []
    for tries, i in enumerate(draws(n, s)):
        if len(out) == count or tries >= max(10_000, count * 64 + n):
            break
        if i not in taken:
            taken.add(i)
            out.append(i)
    for i in range(n):
        if len(out) == count:
            break
        if i not in taken:
            taken.add(i)
            out.append(i)
    return out


def get(x, pos):
    return np.packbits((x[pos] & 1).astype(np.uint8)).tobytes()


def put(x, pos, data):
    bits = np.unpackbits(np.frombuffer(data, np.uint8)).astype(np.int16)
    x[pos] = (x[pos] & ~1) | bits


def keys(password, salt):
    k = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, ROUNDS, 64)
    return k[:32], k[32:]


def open_wire(x, password, version):
    n = len(x)
    draws = mulberry_draws if version == 2 else sha_draws
    cap = max(0, (n - 128) // 8)
    if cap < 38:
        raise ValueError("audio too short")
    salt_at = positions(n, 128, seed(f"songseal.salt.v{version}", struct.pack("<I", n)), draws=draws)
    aes, stego = keys(password, get(x, salt_at))
    s = seed(f"songseal.payload.v{version}", stego)
    size = struct.unpack("<I", get(x, positions(n, 32, s, salt_at, draws)))[0]
    if size < 34 or size + 4 > cap:
        raise InvalidTag
    wire = get(x, positions(n, (size + 4) * 8, s, salt_at, draws))
    plain = AESGCM(aes).decrypt(wire[4:16], wire[16:], None)
    ver, depth, length = struct.unpack_from("<BBI", plain)
    if ver != version or depth != 1 or 6 + length > len(plain):
        raise ValueError("bad inner header")
    return plain[6:6 + length].decode()


def open_v1(x, password):
    n = len(x)
    head_at = positions(n, 336, seed("songseal.header.v1"))
    head = get(x, head_at)
    if head[:4] != b"SS01" or zlib.crc32(head[:38]) != struct.unpack_from("<I", head, 38)[0]:
        raise InvalidTag
    aes, stego = keys(password, head[6:22])
    size = struct.unpack_from("<I", head, 34)[0]
    body = get(x, positions(n, size * 8, seed("songseal.payload.v1", stego), head_at))
    return AESGCM(aes).decrypt(head[22:34], body, None).decode()


def decode(x, password):
    """Returns (format version, message), or None when nothing authenticates."""
    for version in (4, 3, 2, 1):
        try:
            return version, open_v1(x, password) if version == 1 else open_wire(x, password, version)
        except InvalidTag:
            continue
    return None


def encode(x, password, message, salt=None, iv=None):
    x, n = x.copy(), len(x)
    salt, iv = salt or os.urandom(16), iv or os.urandom(12)
    text = message.encode()
    aes, stego = keys(password, salt)
    body = iv + AESGCM(aes).encrypt(iv, struct.pack("<BBI", 4, 1, len(text)) + text, None)
    wire = struct.pack("<I", len(body)) + body
    if len(wire) > (n - 128) // 8:
        raise ValueError("message too large")
    salt_at = positions(n, 128, seed("songseal.salt.v4", struct.pack("<I", n)))
    put(x, salt_at, salt)
    put(x, positions(n, len(wire) * 8, seed("songseal.payload.v4", stego), salt_at), wire)
    return x


def check(root):
    fixtures = Path(root) / "spec" / "fixtures"
    ok = True
    for f in json.loads((fixtures / "manifest.json").read_text())["fixtures"]:
        ch, rate, sealed = read_wav(fixtures / f["wavFile"])
        got = decode(sealed, f["password"])
        good = got == (f["formatVersion"], f["message"])
        line = f"v{f['formatVersion']} fixture decode: {'pass' if good else 'FAIL'}"
        if f["formatVersion"] == 4:
            cover = np.frombuffer(bytes.fromhex(f["pcmHex"]), "<i2")
            mine = encode(cover, f["password"], f["message"], bytes.fromhex(f["entropy"]["saltHex"]), bytes.fromhex(f["entropy"]["ivHex"]))
            same = np.array_equal(mine, sealed)
            good = good and same
            line += f", encode bit-identical: {'pass' if same else 'FAIL'}"
        print(line)
        ok = ok and good
    return ok


if __name__ == "__main__":
    cmd, *a = sys.argv[1:]
    if cmd == "check":
        sys.exit(0 if check(a[0]) else 1)
    if cmd == "decode":
        got = decode(read_wav(a[0])[2], a[1])
        print(json.dumps({"format": got[0], "message": got[1]} if got else None))
        sys.exit(0 if got else 1)
    if cmd == "encode":
        ch, rate, x = read_wav(a[0])
        extra = [bytes.fromhex(v) for v in a[4:6]]
        write_wav(a[1], ch, rate, encode(x, a[2], a[3], *extra))
