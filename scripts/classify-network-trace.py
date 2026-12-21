"""Fail-closed classification of descriptor-decoded Linux strace evidence.

strace must follow every child from exec, decode socket descriptors (-yy), and
suppress string contents (-s 0). This is a bounded runtime observation, not a
proof about unexecuted paths or other operating systems.
"""
import argparse
import ipaddress
import json
import re
from pathlib import Path

OUTBOUND = {"connect", "sendto", "sendmsg", "sendmmsg", "write", "writev",
            "pwrite64", "pwritev", "pwritev2", "sendfile", "splice", "vmsplice", "tee"}
READ_ONLY = {"recvfrom", "recvmsg", "recvmmsg", "getsockname", "getpeername",
             "getsockopt", "shutdown", "listen"}
CALL = re.compile(r"^(?:\d+\.\d+\s+)?(\w+)\((.*)\)\s+=\s+(.*)$")
SOCKET_KIND = re.compile(r"^(?:TCP|UDP|RAW|UNIX|NETLINK|socket|SCTP|DCCP|PACKET)", re.I)

def ip_category(address):
    try:
        value = ipaddress.ip_address(address.split("%", 1)[0])
        value = getattr(value, "ipv4_mapped", None) or value
        return "loopback" if value.is_loopback else "nonloopback"
    except ValueError:
        return "unresolved"

def destination(args):
    families = re.findall(r"sa_family=(AF_\w+)", args)
    if families:
        family = families[0]
        if family == "AF_UNIX":
            return "unix-ipc"
        if family == "AF_NETLINK":
            return "kernel-netlink"
        if family == "AF_UNSPEC":
            return "disconnect"
        if family in ("AF_INET", "AF_INET6"):
            addresses = re.findall(r'inet_addr\("([^"]+)"\)|inet_pton\(AF_INET6, "([^"]+)"', args)
            values = [a or b for a, b in addresses]
            if not values:
                return "unresolved"
            categories = [ip_category(x) for x in values]
            return "nonloopback" if "nonloopback" in categories else ("loopback" if all(x == "loopback" for x in categories) else "unresolved")
        return "unresolved"
    # -yy queries live kernel descriptor metadata, including connected sockets
    # whose sendmsg/write calls have no sockaddr. Inode numbers alone never pass.
    match = re.match(r"\d+<(.+?)>(?:,|$)", args)
    if not match:
        return "unresolved"
    descriptor = match[1]
    if descriptor.startswith("UNIX"):
        return "unix-ipc"
    if descriptor.startswith("NETLINK"):
        return "kernel-netlink"
    if descriptor.startswith(("TCP", "UDP")) and "->" in descriptor:
        endpoints = descriptor.split("[", 1)[-1].rstrip("]").split("->")
        categories = []
        for endpoint in endpoints:
            endpoint = endpoint.strip()
            if endpoint.startswith("["):
                host = endpoint[1:endpoint.rfind("]")]
            else:
                host = endpoint.rsplit(":", 1)[0]
            categories.append(ip_category(host))
        return "nonloopback" if "nonloopback" in categories else ("loopback" if all(x == "loopback" for x in categories) else "unresolved")
    if not SOCKET_KIND.match(descriptor) and (descriptor.startswith(("/", "pipe:", "anon_inode:"))):
        return "non-network-fd"
    return "unresolved"

def classify_call(name, args, result):
    if name.startswith("io_uring"):
        return "unsupported-async-io"
    if name == "socket":
        family = args.split(",", 1)[0]
        return "socket-created" if family in ("AF_UNIX", "AF_NETLINK", "AF_INET", "AF_INET6") else "unresolved"
    if name == "socketpair":
        return "unix-ipc" if args.startswith("AF_UNIX,") else "unresolved"
    if name == "setsockopt":
        if re.search(r"MEMBERSHIP|JOIN|MCAST|MULTICAST_IF", args):
            return "unresolved"
        return "socket-option"
    if name in {"splice", "tee"}:
        # Both the input and output descriptors matter for zero-copy transfers.
        pattern = (r"^(\d+(?:<.+?>)?), (?:NULL|\[[^\]]*\]|0x[0-9a-f]+), (\d+(?:<.+?>)?),"
                   if name == "splice" else r"^(\d+(?:<.+?>)?), (\d+(?:<.+?>)?),")
        match = re.match(pattern, args)
        if not match:
            return "unresolved"
        categories = [destination(fd + ",") for fd in match.groups()]
        if "nonloopback" in categories:
            return "nonloopback"
        if "unresolved" in categories:
            return "unresolved"
        return next((item for item in categories if item != "non-network-fd"), "non-network-fd")
    if name in {"accept", "accept4"} and re.match(r"\d+<", result):
        return destination(result)
    if name in OUTBOUND or name in {"bind", "accept", "accept4"}:
        category = destination(args)
        if category == "non-network-fd" and name not in {"write", "writev", "pwrite64", "pwritev", "pwritev2", "sendfile", "splice", "vmsplice", "tee"}:
            return "unresolved"
        if category == "unresolved" and name in {"write", "writev", "pwrite64", "pwritev", "pwritev2"} and result.startswith("-1 EBADF"):
            return "invalid-fd"
        return category
    lifecycle = {"execve", "execveat", "clone", "clone3", "fork", "vfork", "exit", "exit_group",
                 "wait4", "waitid", "kill", "tkill", "tgkill", "rt_sigqueueinfo",
                 "rt_tgsigqueueinfo", "pidfd_send_signal", "pidfd_open", "pidfd_getfd",
                 "close", "close_range", "dup", "dup2", "dup3", "fcntl", "restart_syscall"}
    return None if name in READ_ONLY or name in lifecycle else "unresolved"

def classify_directory(directory):
    rows, errors, files = [], [], sorted(Path(directory).glob("trace.*"))
    if not files:
        return {"passed": False, "errors": ["No trace files"], "events": []}
    saw_exec = False
    for path in files:
        pending = None
        terminal = False
        for number, original in enumerate(path.read_text(encoding="utf-8", errors="strict").splitlines(), 1):
            line = re.sub(r"^\d+\.\d+\s+", "", original)
            if re.search(r"strace:|detached|ptrace\(.*(?:failed|denied)", line, re.I):
                errors.append(f"{path.name}:{number}: incomplete instrumentation")
            if "<unfinished ...>" in line:
                if pending is not None:
                    errors.append(f"{path.name}:{number}: overlapping unfinished calls")
                pending = line.replace("<unfinished ...>", "")
                continue
            if line.startswith("<... ") and " resumed>" in line:
                resumed = re.match(r"<\.\.\. (\w+) resumed>(.*)", line)
                if pending is None or not resumed or not pending.startswith(resumed[1] + "("):
                    errors.append(f"{path.name}:{number}: unmatched resumed call")
                    continue
                line = pending + resumed[2]
                pending = None
            if line.startswith("+++ exited with ") or line.startswith("+++ killed by "):
                terminal = True
                continue
            match = CALL.match(line)
            if not match:
                if line and not line.startswith("--- "):
                    errors.append(f"{path.name}:{number}: unparsed record")
                continue
            name, args, result = match.groups()
            saw_exec |= name in {"execve", "execveat"} and result == "0"
            category = classify_call(name, args, result)
            if category:
                rows.append({"trace": path.name, "line": number, "syscall": name, "category": category})
        if pending is not None:
            errors.append(f"{path.name}: unfinished syscall at EOF")
        if not terminal:
            errors.append(f"{path.name}: no process termination record")
    if not saw_exec:
        errors.append("Initial exec was not captured")
    if not any(row["category"] in {"unix-ipc", "loopback", "kernel-netlink"} for row in rows):
        errors.append("No classified socket activity; capture needs a positive control")
    rejected = {"unresolved", "nonloopback", "unsupported-async-io"}
    counts = {}
    for row in rows:
        counts[row["category"]] = counts.get(row["category"], 0) + 1
    return {"passed": not errors and not any(row["category"] in rejected for row in rows),
            "trace_files": len(files), "counts": counts, "errors": errors, "events": rows}

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory")
    args = parser.parse_args()
    report = classify_directory(args.directory)
    print(json.dumps(report, indent=2))
    raise SystemExit(0 if report["passed"] else 1)
