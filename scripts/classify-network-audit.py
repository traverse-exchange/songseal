import ipaddress, json, re, sys
from pathlib import Path
events={}
for line in Path(sys.argv[1]).read_text().splitlines():
    m=re.search(r'audit\(([^)]+)\)',line)
    if m: events.setdefault(m[1],[]).append(line)
out=[]
for event, lines in events.items():
    syscall=next((l for l in lines if l.startswith('type=SYSCALL ')),None)
    if not syscall: continue
    addresses=[m.group(1) for l in lines if l.startswith('type=SOCKADDR ') for m in re.finditer(r'\bsaddr=([0-9a-fA-F]+)',l)]
    if not addresses:
        out.append(dict(event=event,category='unresolved',syscall=syscall))
    for raw in addresses:
        b=bytes.fromhex(raw)
        family=int.from_bytes(b[:2],'little')
        category='unresolved'; address=None; port=None
        if family==1: category='unix-ipc'
        elif family in (2,10) and len(b)>=(8 if family==2 else 24):
            ip=ipaddress.ip_address(b[4:8] if family==2 else b[8:24])
            ip=getattr(ip,'ipv4_mapped',None) or ip
            address=str(ip); port=int.from_bytes(b[2:4],'big')
            category='loopback' if ip.is_loopback else 'nonloopback'
        elif family==16: category='kernel-netlink'
        out.append(dict(event=event,category=category,address=address,port=port,syscall=syscall))
print(json.dumps(out,indent=2))
if not events or not out or any(x['category'] in ('nonloopback','unresolved') for x in out): sys.exit(1)
