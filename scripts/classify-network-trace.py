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
# strace prints this when a thread died before its registers could be read.
NAMELESS = re.compile(r"^\?+\(.*(?:<unfinished \.\.\.>|\)\s+=\s+\?.*)$")
# Calls the kernel observer counts on entry; keep in step with observe-uring.bt.
COUNTED = OUTBOUND | {"bind", "io_uring_enter"}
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
    if name == "io_uring_setup" and result.startswith("-1 "):
        return "async-io-denied"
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
    if name in {"accept", "accept4"} and result.startswith("-1 EAGAIN"):
        return "accept-empty"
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
    uring_setups, uring_submissions, uring_enters = [], 0, []
    cut_short = []
    for path in files:
        pending = None
        terminal = False
        counted = 0
        last = None  # (row or None, line, counted) for a call with no result
        for number, original in enumerate(path.read_text(encoding="utf-8", errors="strict").splitlines(), 1):
            line = re.sub(r"^\d+\.\d+\s+", "", original)
            if re.search(r"strace:|detached|ptrace\(.*(?:failed|denied)", line, re.I):
                errors.append(f"{path.name}:{number}: incomplete instrumentation")
            if pending is None and NAMELESS.match(line):
                if last is not None:
                    errors.append(f"{path.name}:{last[1]}: call without a result before other activity")
                last = (None, number, False)
                continue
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
                if pending is not None:
                    # Termination interrupted this call. strace decoded its
                    # descriptor and address on entry, so judge it on those.
                    started = CALL.match(pending) or CALL.match(pending.rstrip() + ") = ?")
                    name = started[1] if started else "unparsed"
                    if not started or name.startswith("io_uring"):
                        errors.append(f"{path.name}:{number}: {name} interrupted by termination: {pending[:40]!r}")
                    else:
                        category = classify_call(name, started[2], "?")
                        row = {"trace": path.name, "line": number, "syscall": name,
                               "category": category, "interrupted": True}
                        if category:
                            rows.append(row)
                        last = (row, number, name in COUNTED)
                        counted += name in COUNTED
                    pending = None
                if last is not None and (last[0] is None or last[0]["category"] == "unresolved"):
                    cut_short.append((path.name, last[1], last[0], counted - last[2]))
                last = None
                terminal = True
                continue
            match = CALL.match(line)
            if not match:
                if line and not line.startswith("--- "):
                    errors.append(f"{path.name}:{number}: unparsed record")
                continue
            if pending is not None:
                errors.append(f"{path.name}:{number}: activity during an unfinished call")
                pending = None
            name, args, result = match.groups()
            saw_exec |= name in {"execve", "execveat"} and result == "0"
            if name == "io_uring_setup" and re.match(r"\d+", result):
                uring_setups.append((int(path.name.rsplit(".", 1)[1]), int(re.match(r"\d+", result)[0])))
            if name == "io_uring_enter":
                entry = re.match(r"(\d+).*?, (\d+),", args)
                if entry:
                    uring_enters.append((int(path.name.rsplit(".", 1)[1]), int(entry[1]), int(entry[2])))
            if name == "io_uring_enter" and re.fullmatch(r"\d+", result):
                uring_submissions += int(result)
            category = classify_call(name, args, result)
            row = {"trace": path.name, "line": number, "syscall": name, "category": category}
            if category:
                rows.append(row)
            if last is not None:
                errors.append(f"{path.name}:{last[1]}: call without a result before other activity")
            counted += name in COUNTED
            # exit and exit_group never return, so only a dying thread leaves "?".
            last = (row, number, name in COUNTED) if re.fullmatch(r"\?(?: <unavailable>)?", result) and name not in {"exit", "exit_group"} else None
        if pending is not None:
            errors.append(f"{path.name}: unfinished syscall at EOF: {pending.split('(', 1)[0]}")
        if not terminal:
            errors.append(f"{path.name}: no process termination record")
    if not saw_exec:
        errors.append("Initial exec was not captured")
    if not any(row["category"] in {"unix-ipc", "loopback", "kernel-netlink"} for row in rows):
        errors.append("No classified socket activity; capture needs a positive control")
    if cut_short:
        errors.extend(account_for_cut_short_calls(directory, cut_short, rows))
    async_proof = None
    if any(row["category"] == "unsupported-async-io" for row in rows):
        async_proof = validate_uring_evidence(directory, uring_setups, uring_submissions, uring_enters)
        if async_proof["passed"]:
            for row in rows:
                if row["category"] == "unsupported-async-io":
                    row["category"] = "async-io-accounted"
        else:
            errors.extend(async_proof["errors"])
    rejected = {"unresolved", "nonloopback", "unsupported-async-io"}
    counts = {}
    for row in rows:
        counts[row["category"]] = counts.get(row["category"], 0) + 1
    return {"passed": not errors and not any(row["category"] in rejected for row in rows),
            "trace_files": len(files), "counts": counts, "errors": errors, "async_evidence": async_proof, "events": rows}


def account_for_cut_short_calls(directory, cut_short, rows):
    """Accept an undecodable final call only if the kernel shows it never ran.

    When a thread dies while strace holds it at the start of a call, the kernel
    skips the call and strace may print no name or unusable arguments. The kernel
    observer counts outbound calls after that point, so matching counts prove
    that every outbound call that ran is one strace recorded in full.
    """
    records, errors = load_observer(directory)
    if errors:
        return errors
    for trace, line, row, completed in cut_short:
        tid = int(trace.rsplit(".", 1)[1])
        exits = [x for x in records if x.get("event") == "thread-exit" and x.get("tid") == tid]
        if len(exits) != 1 or exits[0].get("outbound") != completed:
            seen = [x.get("outbound") for x in exits]
            errors.append(f"{trace}:{line}: undecodable final call; strace completed {completed}, kernel counted {seen}")
        elif row is None:
            rows.append({"trace": trace, "line": line, "syscall": "unknown", "category": "never-started"})
        else:
            row["category"] = "never-started"
    return errors


def load_observer(directory):
    """Read the kernel observer's records and check that it ran cleanly."""
    root = Path(directory)
    errors = []
    try:
        ready = json.loads((root / "uring-ready.json").read_text())
        service = (root / "uring-service.txt").read_text()
        stderr = (root / "uring.stderr").read_text()
        records = [json.loads(line) for line in (root / "uring.jsonl").read_text().splitlines() if line.strip()]
    except (OSError, ValueError) as exc:
        return [], ["Missing or invalid kernel evidence: " + str(exc)]
    if ready.get("ready") is not True or ready.get("method") != "systemd-notify":
        errors.append("Kernel observer readiness is unverified")
    if "Result=success" not in service or "ExecMainStatus=0" not in service:
        errors.append("Kernel observer did not terminate cleanly")
    if re.search(r"warning|error|lost|failed|dropped|invalid|cannot", stderr, re.I):
        errors.append("Kernel observer reported errors or lost events")
    if sum(x.get("event") == "observer-start" for x in records) != 1 or sum(x.get("event") == "observer-complete" for x in records) != 1:
        errors.append("Incomplete kernel observer lifecycle")
    if not any(x.get("event") == "exec" for x in records):
        errors.append("Kernel observer missed initial exec")
    known_events = {"observer-start", "observer-complete", "exec", "ring", "enter", "submit", "file", "thread-exit"}
    if any(x.get("event") not in known_events for x in records):
        errors.append("Unknown kernel observer record")
    return records, errors


def validate_uring_evidence(directory, setups, submitted_count, enters):
    """Require independent kernel evidence for every accepted async request."""
    from collections import Counter
    records, errors = load_observer(directory)
    if not records:
        return {"passed": False, "errors": errors or ["Kernel observer recorded nothing"]}
    rings = [x for x in records if x.get("event") == "ring"]
    if Counter((x.get("tid"), x.get("fd")) for x in rings) != Counter(setups):
        errors.append("Async ring creation does not match syscall evidence")
    if not setups:
        errors.append("Async activity lacks in-scope ring creation")
    entered = [x for x in records if x.get("event") == "enter"]
    if Counter((x.get("tid"), x.get("fd"), x.get("requested")) for x in entered) != Counter(enters):
        errors.append("Async ring references do not match syscall evidence")
    contexts = {x.get("ctx") for x in rings}
    if any(x.get("known") != 1 or x.get("ctx") not in contexts for x in entered):
        errors.append("Async activity references an unqualified ring")
    if any(x.get("flags", 0) & 2 for x in rings):
        errors.append("SQPOLL ring qualification is unsupported")
    submissions = [x for x in records if x.get("event") == "submit"]
    if len(submissions) != submitted_count:
        errors.append("Async submission count does not match syscall evidence")
    files = {}
    for record in records:
        if record.get("event") == "file":
            files.setdefault((record.get("request"), record.get("generation")), []).append(record.get("mode", 0) & 0o170000)
    # Stable Linux UAPI opcode values. Read/write handlers must independently
    # identify regular files; a socket write cannot qualify as a filesystem call.
    read_write = {1, 2, 4, 5, 22, 23}
    path_operations = {0, 3, 17, 18, 19, 21, 24, 25, 28, 35, 36, 37, 38, 39}
    # EPOLL_CTL (29) only changes which descriptors a process waits on. It carries
    # no payload or address; traffic on those descriptors is classified separately.
    readiness_operations = {29}
    seen = set()
    operations = Counter()
    for request in submissions:
        key = request.get("request"), request.get("generation")
        opcode = request.get("opcode")
        if key in seen:
            errors.append("Duplicate async submission identity")
        seen.add(key)
        operations[opcode] += 1
        if opcode in read_write:
            modes = files.get(key, [])
            if not modes or any(mode != 0o100000 for mode in modes):
                errors.append("Async read/write lacks verified regular-file identity")
        elif opcode not in path_operations | readiness_operations:
            errors.append("Unqualified async opcode: " + str(opcode))
    return {"passed": not errors, "rings": len(rings), "submissions": len(submissions),
            "opcodes": dict(operations), "errors": errors}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory")
    args = parser.parse_args()
    report = classify_directory(args.directory)
    print(json.dumps(report, indent=2))
    raise SystemExit(0 if report["passed"] else 1)
