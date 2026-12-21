import re, sys
from pathlib import Path
events = {}
for line in Path(sys.argv[1]).read_text(errors="strict").split("\n"):
    line = line.split("\x1d", 1)[0]
    m = re.search(r'audit\(([^)]+)\)', line)
    if m:
        events.setdefault(m[1], []).append(line)
key = sys.argv[2]
for lines in events.values():
    if any(l.startswith("type=SYSCALL ") and re.search(r'\bkey="?'+re.escape(key)+r'"?(?:\s|$)', l) for l in lines):
        print("\n".join(lines))
