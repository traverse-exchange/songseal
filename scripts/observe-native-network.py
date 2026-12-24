#!/usr/bin/env python3
"""Run a command while the operating system records which process uses the network.

Windows: Windows Filtering Platform audit events name the program behind every
connection attempt and UDP flow, including blocked ones. The DNS client log names
the process behind every system name lookup.
macOS: packet capture on the pktap interface labels every packet with its process,
and with the process a system service such as the DNS resolver is working for.

A system service that does not say whom it works for is recorded under its own name.
With --marker, traffic that carries a name only the application was given fails the
check whichever process sent it. The control's own name shows that such names are seen.

A control process first makes known local and outside connections. If any of them is
missing from the record, or the record may be incomplete, the check fails. It also
fails if the application under test reached anything but this machine.
"""
import argparse
import ipaddress
import json
import re
import subprocess
import sys
import tempfile
import time
import uuid
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path

CONTROL_ADDRESS = "192.0.2.1"  # Reserved for documentation, never answers.
CONTROL_PORT = 9

CONTROL_PROGRAM = """
import os, socket, sys
name, address, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
server = socket.create_server(("127.0.0.1", 0))
client = socket.create_connection(server.getsockname())
peer, _ = server.accept()
client.sendall(b"x"); peer.recv(1)
udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
udp.sendto(b"x", (address, port))
tcp = socket.socket(); tcp.settimeout(2)
try: tcp.connect((address, port))
except OSError: pass
try: socket.getaddrinfo(name, 443)
except OSError: pass
print(os.getpid())
"""


def is_local(address):
    try:
        ip = ipaddress.ip_address(address.split("%")[0])
    except ValueError:
        return False
    mapped = getattr(ip, "ipv4_mapped", None)
    return (mapped or ip).is_loopback


def event(process, pid, kind, remote, port=None, detail=""):
    return {"process": process, "pid": pid, "kind": kind, "remote": remote, "port": port, "detail": detail}


# --- macOS -----------------------------------------------------------------

PACKET = re.compile(r"^\S+ \((?P<meta>.*?)\) (?P<family>IP6?) (?P<source>\S+) > (?P<target>\S+): (?P<rest>.*)$")
OWNER = re.compile(r"(?:^|, )e?proc (?P<name>.*?):(?P<pid>\d+)(?=, |$)")


ANY_OWNER = re.compile(r"\be?proc (?P<name>.*?):\d+")
NO_PROCESS = "(no process recorded)"


def split_endpoint(text, family):
    """tcpdump writes address.port, and leaves the port out for protocols without one."""
    parts = text.rsplit(".", 1)
    if family == "IP" and text.count(".") == 3:
        return text, None
    if len(parts) == 2 and parts[1].isdigit():
        return parts[0], int(parts[1])
    return text, None


def parse_pktap(lines):
    events, unparsed = [], []
    for line in lines:
        line = line.rstrip("\n")
        if not line.strip() or line[0].isspace():
            continue
        packet = PACKET.match(line)
        if not packet:
            unparsed.append(line)
            continue
        owners = {(m["name"], int(m["pid"])) for m in OWNER.finditer(packet["meta"])}
        source, source_port = split_endpoint(packet["source"], packet["family"])
        target, target_port = split_endpoint(packet["target"], packet["family"])
        inbound = ", in" in packet["meta"]
        remote, port = (source, source_port) if inbound else (target, target_port)
        # A packet with one outside end is outside traffic whichever way it travels.
        if is_local(remote) and not (is_local(source) and is_local(target)):
            remote, port = (target, target_port) if inbound else (source, source_port)
        kind = "dns" if 53 in (source_port, target_port) else "packet"
        # Traffic the kernel ties to no process is still listed, so it shows up as unexplained.
        for name, pid in owners or {(NO_PROCESS, 0)}:
            events.append(event(name, pid, kind, remote, port, packet["rest"][:200]))
    return events, unparsed


def check_unreadable(lines, matches):
    """An unreadable line about the application is a gap in its record. The rest are counted by kind."""
    errors, others = [], Counter()
    for line in lines:
        if any(matches(m["name"]) for m in ANY_OWNER.finditer(line)):
            errors.append("Unreadable capture line: " + line[:300])
        else:
            others[re.sub(r"^.*?\)\s*", "", line).split(",")[0].split(" ")[0][:20]] += 1
    return errors, dict(others.most_common(20))


BUFFER_LIMIT = "debug.bpf_maxbufsize"  # macOS quietly shrinks a larger capture buffer to this.
BUFFER_KIB = 32768


class MacObserver:
    def __init__(self, directory):
        self.capture = directory / "pktap.txt"
        self.log = directory / "tcpdump.log"
        self.pid = directory / "tcpdump.pid"
        # Turning packets into text while recording is too slow for a busy machine and loses some.
        self.raw = Path(tempfile.mkdtemp()) / "capture.pcapng"

    def set_buffer_limit(self, size):
        subprocess.run(["sudo", "-n", "sysctl", "-w", f"{BUFFER_LIMIT}={size}"], check=True)

    def start(self):
        self.old_limit = subprocess.run(["sysctl", "-n", BUFFER_LIMIT], check=True, capture_output=True, text=True).stdout.strip()
        self.set_buffer_limit(BUFFER_KIB * 1024)
        self.errors = self.log.open("w")
        self.process = subprocess.Popen(
            ["sudo", "-n", "sh", "-c", 'echo $$ > "$1"; exec nice -n -20 tcpdump -i pktap,all -s 512 -B "$3" -w "$2"',
             "sh", str(self.pid), str(self.raw), str(BUFFER_KIB)],
            stderr=self.errors)
        deadline = time.time() + 30
        while "listening on" not in self.log.read_text():
            if self.process.poll() is not None or time.time() > deadline:
                raise SystemExit("tcpdump did not start: " + self.log.read_text())
            time.sleep(0.2)

    def stop(self):
        time.sleep(3)
        # Signal tcpdump itself: sudo ignores a signal sent from its own process group.
        subprocess.run(["sudo", "-n", "kill", "-INT", self.pid.read_text().strip()], check=True)
        self.process.wait(timeout=30)
        self.errors.close()
        self.set_buffer_limit(self.old_limit)
        with self.capture.open("w") as output, (self.capture.parent / "tcpdump-read.log").open("w") as errors:
            subprocess.run(["sudo", "-n", "tcpdump", "-r", str(self.raw), "-k", "-nn"], check=True, stdout=output, stderr=errors)
        subprocess.run(["sudo", "-n", "rm", str(self.raw)], check=True)
        problems = []
        log = self.log.read_text()
        dropped = re.search(r"(\d+) packets? dropped by kernel", log)
        if not dropped or int(dropped[1]):
            problems.append("Capture totals missing or packets dropped: " + log.strip()[-300:])
        with self.capture.open(errors="replace") as lines:
            events, unparsed = parse_pktap(lines)
        return events, unparsed, problems


# --- Windows ---------------------------------------------------------------

AUDIT = {"connections": "{0CCE9226-69AE-11D9-BED3-505054503030}", "processes": "{0CCE922B-69AE-11D9-BED3-505054503030}"}
DNS_LOG = "Microsoft-Windows-DNS-Client/Operational"
NAMESPACE = "{http://schemas.microsoft.com/win/2004/08/events/event}"


def number(text):
    return int(text, 0) if text else 0


def read_windows_event(element):
    system = element.find(NAMESPACE + "System")
    identifier = int(system.find(NAMESPACE + "EventID").text)
    execution = system.find(NAMESPACE + "Execution")
    data = {d.get("Name"): (d.text or "") for d in element.iter(NAMESPACE + "Data")}
    return identifier, int(execution.get("ProcessID")), data


def parse_windows(security, dns):
    names, events = {}, []
    for identifier, _, data in security:
        if identifier == 4688:
            names[number(data["NewProcessId"])] = data["NewProcessName"].rsplit("\\", 1)[-1]
        elif identifier in (5156, 5157):
            process = data["Application"].rsplit("\\", 1)[-1]
            pid = number(data["ProcessID"])
            names.setdefault(pid, process)
            outbound = data["Direction"] == "%%14593"
            # The audit lists the two ends by role for outbound and inbound alike.
            remote, port = (data["DestAddress"], data["DestPort"]) if outbound else (data["SourceAddress"], data["SourcePort"])
            if is_local(remote) and not (is_local(data["SourceAddress"]) and is_local(data["DestAddress"])):
                remote, port = data["DestAddress"], data["DestPort"]
            state = "allowed" if identifier == 5156 else "blocked"
            events.append(event(process, pid, "connection", remote, number(port), state + " protocol " + data["Protocol"]))
    for identifier, pid, data in dns:
        if identifier == 3006:
            events.append(event(names.get(pid, "unknown"), pid, "dns", data.get("QueryName", ""), 53, "lookup"))
    return events


class WindowsObserver:
    def __init__(self, directory):
        self.directory = directory

    def run(self, *command):
        return subprocess.run(command, check=True, capture_output=True, text=True, encoding="utf-8", errors="replace").stdout

    def start(self):
        self.run("wevtutil", "sl", "Security", "/ms:536870912")
        for subcategory in AUDIT.values():
            self.run("auditpol", "/set", f"/subcategory:{subcategory}", "/success:enable", "/failure:enable")
        self.run("wevtutil", "sl", DNS_LOG, "/e:false")
        self.run("wevtutil", "sl", DNS_LOG, "/ms:134217728")
        self.run("wevtutil", "sl", DNS_LOG, "/e:true", "/q:true")
        time.sleep(2)
        self.started = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(time.time() - 1))

    def query(self, log, identifiers, name):
        chosen = " or ".join(f"EventID={i}" for i in identifiers)
        text = self.run("wevtutil", "qe", log, "/f:xml", "/e:Events",
                        f"/q:*[System[({chosen}) and TimeCreated[@SystemTime>='{self.started}']]]")
        (self.directory / name).write_text(text, encoding="utf-8")
        return [read_windows_event(e) for e in ET.fromstring(text)]

    def stop(self):
        time.sleep(5)
        problems = []
        # Event 1101 reports audit records lost, 1102 a cleared log.
        if self.query("Security", (1101, 1102, 4612), "security-loss.xml"):
            problems.append("Audit records were lost or the log was cleared")
        security = self.query("Security", (4688, 5156, 5157), "security.xml")
        dns = self.query(DNS_LOG, (3006,), "dns.xml")
        return parse_windows(security, dns), [], problems


# --- Shared ----------------------------------------------------------------

def check_control(events, pid, name):
    own = [e for e in events if e["pid"] == pid]
    seen = {
        "local connection": any(is_local(e["remote"]) for e in own),
        "outside connection attempt": any(e["remote"] == CONTROL_ADDRESS and e["port"] == CONTROL_PORT and re.search(r"UDP|protocol 17", e["detail"]) for e in own),
        "unanswered outside connection": any(e["remote"] == CONTROL_ADDRESS and e["port"] == CONTROL_PORT and re.search(r"Flags|protocol 6", e["detail"]) for e in own),
        "name lookup": any(e["kind"] == "dns" and (name in e["remote"] or name in e["detail"]) for e in own),
    }
    return ["Control not observed: " + what for what, found in seen.items() if not found]


def name_matcher(patterns):
    """Exact process names, or the start of one when the pattern ends in *."""
    lowered = [p.lower() for p in patterns]
    return lambda process: any(process.lower().startswith(p[:-1]) if p.endswith("*") else process.lower() == p for p in lowered)


def check_application(events, matches, running=()):
    """An application with no network events at all must at least have been seen running."""
    own = [e for e in events if matches(e["process"])]
    errors = [f"{e['process']}:{e['pid']} {e['kind']} {e['remote']}:{e['port']} {e['detail']}".strip()
              for e in own if e["kind"] == "dns" or not is_local(e["remote"])]
    if not own and not any(matches(name) for name in running):
        errors.append("The application was not observed at all")
    return own, errors


def check_marker(events, marker):
    """Traffic for a name that only the application was given, in any process."""
    return [f"{e['process']}:{e['pid']} {e['remote']} {e['detail']}".strip()
            for e in events if marker in e["remote"].lower() or marker in e["detail"].lower()]


def run_and_watch(command):
    """Run the command, noting on macOS which programs were running meanwhile."""
    process, running = subprocess.Popen(command), set()
    while process.poll() is None:
        if sys.platform == "darwin":
            listing = subprocess.run(["ps", "-axo", "comm="], capture_output=True, text=True, errors="replace").stdout
            # Packet records shorten names to 16 characters, so do the same here.
            running.update(line.strip().rsplit("/", 1)[-1][:16] for line in listing.splitlines())
        time.sleep(0.5)
    return process.returncode, running


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--application", required=True, action="append", help="Process name to check, or its start followed by *. Repeat for more")
    parser.add_argument("--marker", help="Text, in lower case, that no process may look up")
    parser.add_argument("--evidence", required=True, type=Path)
    parser.add_argument("command", nargs=argparse.REMAINDER)
    options = parser.parse_args()
    command = options.command[1:] if options.command[:1] == ["--"] else options.command
    if not command:
        parser.error("a command is required")
    options.evidence.mkdir(parents=True, exist_ok=True)
    observer = {"darwin": MacObserver, "win32": WindowsObserver}[sys.platform](options.evidence)

    observer.start()
    name = f"songseal-{uuid.uuid4().hex}.example.com"
    try:
        # The interpreter's own path avoids launcher processes with a different ID.
        control = subprocess.run([getattr(sys, "_base_executable", sys.executable), "-c", CONTROL_PROGRAM, name, CONTROL_ADDRESS, str(CONTROL_PORT)],
                                 check=True, capture_output=True, text=True)
        status, running = run_and_watch(command)
    finally:
        events, unparsed, problems = observer.stop()

    matches = name_matcher(options.application)
    own, errors = check_application(events, matches, running)
    unreadable, other_unreadable = check_unreadable(unparsed, matches)
    problems += unreadable
    problems += check_control(events, int(control.stdout), name)
    marked = check_marker(events, options.marker) if options.marker else []
    if options.marker and not check_marker(events, name):
        problems.append("Control name not observed in any process")
    if status:
        problems.append(f"The command failed with status {status}")
    report = {
        "passed": not errors and not problems and not marked,
        "application_events": len(own),
        "application_seen_running": sorted(name for name in running if matches(name)),
        "application_processes": sorted({f"{e['process']}:{e['pid']}" for e in own}),
        "application_outside_activity": errors[:50],
        # Mostly protocols without an address, such as ARP.
        "other_unreadable_lines": other_unreadable,
        "marker": options.marker,
        "marked_activity_in_any_process": marked[:50],
        "problems": problems[:50],
        # Nothing says who sent these, so they limit what a pass means.
        "unattributed_outside_addresses": dict(Counter(e["remote"] for e in events if e["process"] == NO_PROCESS and not is_local(e["remote"])).most_common(20)),
        # Other programs on the machine, for context. They are not judged.
        "other_outside_activity": dict(Counter(e["process"] for e in events if not matches(e["process"]) and not is_local(e["remote"])).most_common(20)),
    }
    (options.evidence / "report.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
