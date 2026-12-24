import importlib.util
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

spec = importlib.util.spec_from_file_location("observer", Path(__file__).resolve().parents[2] / "scripts/observe-native-network.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

is_app = module.name_matcher(["Songseal*"])

LOCAL = "10:00:00.000001 (lo0, proc Songseal:50, svc BE, out, so) IP 127.0.0.1.5000 > 127.0.0.1.6000: Flags [S], length 0"

class MacCaptureTests(unittest.TestCase):
    def errors(self, *lines):
        events, unparsed = module.parse_pktap([LOCAL, *lines])
        self.assertEqual(unparsed, [])
        return module.check_application(events, is_app)[1]

    def test_loopback_is_clean(self):
        self.assertEqual(self.errors("10:00:00.1 (lo0, proc Songseal Helper :51, svc BE, in, so) IP6 ::1.5000 > ::1.6000: Flags [.], length 0"), [])

    def test_outside_packet_is_rejected_in_both_directions(self):
        self.assertEqual(len(self.errors("10:00:00.1 (en0, proc Songseal Helper :51, svc BE, out, so) IP 10.0.0.5.5000 > 192.0.2.1.443: Flags [S], length 0")), 1)
        self.assertEqual(len(self.errors("10:00:00.1 (en0, proc Songseal:50, svc BE, in, so) IP 192.0.2.1.443 > 10.0.0.5.5000: Flags [.], length 0")), 1)

    def test_lookup_made_for_the_app_by_the_resolver_is_rejected(self):
        self.assertEqual(len(self.errors("10:00:00.1 (en0, proc mDNSResponder:200, eproc Songseal:50, svc BE, out, so) IP 10.0.0.5.5000 > 10.0.0.1.53: 1+ A? a.example.com. (31)")), 1)

    def test_other_programs_are_not_blamed_on_the_app(self):
        self.assertEqual(self.errors("10:00:00.1 (en0, proc curl:90, svc BE, out, so) IP 10.0.0.5.5000 > 192.0.2.1.443: Flags [S], length 0"), [])

    def test_multicast_is_outside(self):
        self.assertEqual(len(self.errors("10:00:00.1 (en0, proc Songseal:50, svc BE, out, so) IP 10.0.0.5.5353 > 224.0.0.251.5353: 0 PTR (QM)? x.local. (30)")), 1)

    def test_unreadable_lines_are_reported(self):
        self.assertEqual(module.parse_pktap(["Songseal something else"])[1], ["Songseal something else"])

    def test_missing_application_fails(self):
        self.assertEqual(module.check_application([], is_app)[1], ["The application was not observed at all"])

    def test_silent_application_passes_only_if_it_was_running(self):
        self.assertEqual(module.check_application([], is_app, {"Songseal Helper "})[1], [])
        self.assertEqual(len(module.check_application([], is_app, {"Finder"})[1]), 1)

    def test_exact_names_do_not_match_longer_ones(self):
        matches = module.name_matcher(["App", "com.apple.WebKit*"])
        self.assertTrue(matches("App") and matches("com.apple.WebKit"))
        self.assertFalse(matches("AppStore") or matches("com.apple.Web"))

def windows_event(identifier, pid=4, **data):
    fields = "".join(f"<Data Name='{k}'>{v}</Data>" for k, v in data.items())
    return module.read_windows_event(ET.fromstring(
        f"<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><EventID>{identifier}</EventID>"
        f"<Execution ProcessID='{pid}' ThreadID='1'/></System><EventData>{fields}</EventData></Event>"))

def connection(target, identifier=5156, application=r"\device\harddiskvolume4\app\songseal.exe", pid=70, protocol=6, direction="%%14593"):
    return windows_event(identifier, ProcessID=pid, Application=application, Direction=direction, SourceAddress="127.0.0.1" if module.is_local(target) else "10.0.0.5",
                         SourcePort=5000, DestAddress=target, DestPort=443, Protocol=protocol)

class WindowsAuditTests(unittest.TestCase):
    def errors(self, *security, dns=()):
        return module.check_application(module.parse_windows([connection("127.0.0.1"), *security], dns), is_app)[1]

    def test_loopback_is_clean(self):
        self.assertEqual(self.errors(connection("::1")), [])

    def test_outside_attempts_are_rejected_even_when_blocked(self):
        self.assertEqual(len(self.errors(connection("192.0.2.1"))), 1)
        self.assertEqual(len(self.errors(connection("192.0.2.1", identifier=5157, protocol=17))), 1)

    def test_inbound_outside_connection_is_rejected(self):
        self.assertEqual(len(self.errors(connection("192.0.2.1", direction="%%14592"))), 1)

    def test_name_lookup_is_matched_by_process(self):
        started = windows_event(4688, NewProcessId="0x50", NewProcessName=r"C:\app\Songseal.exe")
        self.assertEqual(len(self.errors(started, dns=[windows_event(3006, pid=0x50, QueryName="a.example.com")])), 1)
        self.assertEqual(self.errors(started, dns=[windows_event(3006, pid=0x51, QueryName="a.example.com")]), [])

class ControlTests(unittest.TestCase):
    def test_every_control_action_must_be_seen(self):
        events = [
            module.event("python", 9, "packet", "127.0.0.1", 1, "Flags [S]"),
            module.event("python", 9, "packet", "192.0.2.1", 9, "UDP, length 1"),
            module.event("python", 9, "packet", "192.0.2.1", 9, "Flags [S]"),
            module.event("python", 9, "dns", "10.0.0.1", 53, "1+ A? name.example.com. (31)"),
        ]
        self.assertEqual(module.check_control(events, 9, "name.example.com"), [])
        for index in range(len(events)):
            self.assertEqual(len(module.check_control(events[:index] + events[index + 1:], 9, "name.example.com")), 1)
        self.assertEqual(len(module.check_control(events, 10, "name.example.com")), 4)

class UnreadableLineTests(unittest.TestCase):
    matches = staticmethod(module.name_matcher(["App", "com.apple.WebKit*"]))

    def test_lines_about_the_application_fail(self):
        lines = ["10:00:00.1 (en0, proc App:12, out) IP garbled", "10:00:00.1 (en0, proc nehelper:3, eproc App:12, out) ???",
                 "10:00:00.1 (en0, proc com.apple.WebKit.Networking:13, out) IP6 garbled", "10:00:00.1 (en0, proc AppStore:14, out) IP garbled",
                 "10:00:00.1 (en0, out) ARP, Request who-has 10.0.0.1 tell 10.0.0.2, length 28"]
        errors, others = module.check_unreadable(module.parse_pktap(lines)[1], self.matches)
        self.assertEqual(len(errors), 3)
        self.assertEqual(others, {"IP": 1, "ARP": 1})

    def test_traffic_without_a_process_is_listed(self):
        events, unparsed = module.parse_pktap(["10:00:00.1 (en0, out) IP 10.0.0.5.5000 > 192.0.2.1.443: UDP, length 1"])
        self.assertEqual(unparsed, [])
        self.assertEqual([(e["process"], e["remote"]) for e in events], [(module.NO_PROCESS, "192.0.2.1")])

class MarkerTests(unittest.TestCase):
    def test_marked_name_is_found_in_any_process(self):
        events = [
            module.event("mDNSResponder", 3, "dns", "10.0.0.1", 53, "1+ A? Probe-7.example.com. (31)"),
            module.event("svchost.exe", 4, "dns", "probe-8.example.com", 53, "lookup"),
            module.event("mDNSResponder", 3, "dns", "10.0.0.1", 53, "1+ A? apple.com. (31)"),
        ]
        self.assertEqual(len(module.check_marker(events, "probe-")), 2)
        self.assertEqual(module.check_marker(events, "other-"), [])

if __name__ == "__main__":
    unittest.main()
