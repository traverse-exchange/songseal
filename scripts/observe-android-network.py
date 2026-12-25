#!/usr/bin/env python3
"""Run a command while an Android emulator counts one app's outside network use.

Android gives every app its own user ID. Firewall rules count each packet that ID, or
an isolated web renderer, sends anywhere but the device itself. Name lookups are sent by a
shared service, which only members of the "inet" group may ask, so the running app must not
be a member. Needs a device where adb can become root, such as an AOSP emulator.

The same kind of rule must first catch traffic sent on purpose under the adb shell's user ID.
The app has no INTERNET permission, so the same traffic under its own ID must be refused.
"""
import argparse
import json
import re
import subprocess
import sys
import time
from pathlib import Path

ISOLATED = "90000-99999"  # App zygote and isolated service user IDs.
SHELL = "2000"
INTERNET_GROUP = "3003"  # Android only lets members of this group ask for name lookups.
LOG_GROUP = "30"  # The rules copy matching packets here, so the report can say where they went.
CONTROL_ADDRESSES = {"iptables": "192.0.2.1", "ip6tables": "2001:db8::1"}


def adb(*arguments, check=True):
    return subprocess.run(["adb", *arguments], check=check, capture_output=True, text=True, errors="replace", timeout=90).stdout


def become_root():
    for attempt in range(10):
        if attempt:
            time.sleep(2)
        adb("wait-for-device")  # A new emulator can drop out for a moment, and the commands below then fail.
        adb("root", check=False)
        adb("wait-for-device")
        if adb("shell", "id", "-u", check=False).strip() == "0":
            return
    raise SystemExit("The device does not allow root")


def parse_counters(listing, count=3):
    """Packet totals of the first rules in an `iptables -nvxL` listing: shell, app, isolated IDs."""
    rows = [line.split() for line in listing.splitlines()[2:2 + count]]
    if len(rows) != count or not all(row and row[0].isdigit() and "owner" in row for row in rows):
        raise ValueError("Unexpected firewall listing: " + listing[:400])
    return [int(row[0]) for row in rows]


def groups(status):
    """The group IDs in a /proc/PID/status file."""
    return re.search(r"^Groups:(.*)$", status, re.M)[1].split()


class Observer:
    def __init__(self, package, evidence):
        self.evidence = evidence
        become_root()
        found = re.search(rf"^package:{re.escape(package)} uid:(\d+)", adb("shell", "pm", "list", "packages", "-U", package), re.M)
        if not found:
            raise SystemExit(package + " is not installed")
        self.uid = found[1]
        adb("shell", "am", "force-stop", package)
        for tool in CONTROL_ADDRESSES:
            for owner in (ISOLATED, self.uid, SHELL):
                adb("shell", tool, "-w", "-I", "OUTPUT", "1", "!", "-o", "lo", "-m", "owner", "--uid-owner", owner,
                    "-j", "NFLOG", "--nflog-group", LOG_GROUP)
        captures = {"packets.txt": ["nflog:" + LOG_GROUP], "lookups.txt": ["any", "port", "53"]}
        running = {}
        for name, (interface, *only) in captures.items():
            running[name] = subprocess.Popen(["adb", "shell", "tcpdump", "-i", interface, "-nn", "-l", *only],
                                             stdout=(evidence / name).open("w"), stderr=subprocess.STDOUT)
        time.sleep(3)
        for name, process in running.items():
            if process.poll() is not None:
                raise SystemExit("Capture did not start: " + (evidence / name).read_text())

    def packets(self, label):
        totals = {}
        for tool in CONTROL_ADDRESSES:
            listing = adb("shell", tool, "-w", "-nvxL", "OUTPUT")
            (self.evidence / f"{label}-{tool}.txt").write_text(listing)
            totals[tool] = parse_counters(listing)
        return totals

    def looked_up(self, name):
        time.sleep(2)
        return name in (self.evidence / "lookups.txt").read_text(errors="replace")

    def application_groups(self, package):
        pid = adb("shell", "pidof", package, check=False).split()
        return groups(adb("shell", "cat", f"/proc/{pid[0]}/status")) if pid else None

    def send(self, user, name):
        output = ""
        for address in CONTROL_ADDRESSES.values():
            output += adb("shell", f"echo x | timeout 5 su {user} toybox nc -u -w 1 {address} 9 2>&1", check=False)
        return output + adb("shell", f"timeout 10 su {user} ping -c 1 -W 1 observer-{name}-control.example.com 2>&1", check=False)

    def control(self, patience=60):
        """Send the shell's traffic until the rules and the capture both see it, then the app's once.

        Android reports that it has booted a few seconds before its network is ready, and until then
        nothing can leave the device. If the traffic is never seen, main() fails the run.
        """
        deadline = time.monotonic() + patience
        while True:
            output = self.send(f"{SHELL},{SHELL},{INTERNET_GROUP}", "shell")
            seen = self.looked_up("observer-shell-control") and self.packets("control")["iptables"][0]
            if seen or time.monotonic() >= deadline:
                return output + self.send(self.uid, "app")

    def packet_log(self):
        time.sleep(2)
        return [line.strip() for line in (self.evidence / "packets.txt").read_text(errors="replace").splitlines() if " IP" in line]

    def reset(self):
        for tool in CONTROL_ADDRESSES:
            adb("shell", tool, "-w", "-Z", "OUTPUT")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--package", required=True)
    parser.add_argument("--evidence", required=True, type=Path)
    parser.add_argument("command", nargs=argparse.REMAINDER)
    options = parser.parse_args()
    command = options.command[1:] if options.command[:1] == ["--"] else options.command
    if not command:
        parser.error("a command is required")
    options.evidence.mkdir(parents=True, exist_ok=True)

    observer, problems = Observer(options.package, options.evidence), []
    control_output = observer.control()
    control_packets = observer.packets("control")
    # The emulator may have no IPv6 route, in which case no IPv6 packet can leave it either.
    if not control_packets["iptables"][0]:
        problems.append("Control not observed: outside packet")
    if not observer.looked_up("observer-shell-control"):
        problems.append("Control not observed: name lookup. " + (options.evidence / "lookups.txt").read_text(errors="replace")[-600:])
    if any(any(row[1:]) for row in control_packets.values()) or observer.looked_up("observer-app-control"):
        problems.append("The system let the app's user ID use the network")
    observer.reset()
    logged = len(observer.packet_log())

    status = subprocess.run(command).returncode
    app_groups = observer.application_groups(options.package)
    if status:
        problems.append(f"The command failed with status {status}")
    packets = observer.packets("application")
    if any(any(row[1:]) for row in packets.values()):
        problems.append("The app sent packets off the device")
    if app_groups is None:
        problems.append("The app was not running at the end")
    elif INTERNET_GROUP in app_groups:
        problems.append("The app may use the network and ask for name lookups")
    report = {"passed": not problems, "user_id": observer.uid, "control_packets": control_packets, "control_output": control_output[-800:],
              "application_packets": packets,
              "application_packet_log": observer.packet_log()[logged:][:80], "application_groups": app_groups, "problems": problems}
    (options.evidence / "report.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
