import importlib.util
import unittest
from pathlib import Path
from unittest import mock

spec = importlib.util.spec_from_file_location("android_observer", Path(__file__).resolve().parents[2] / "scripts/observe-android-network.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

LISTING = """Chain OUTPUT (policy ACCEPT 10 packets, 900 bytes)
    pkts      bytes target     prot opt in     out     source               destination
       {}       60 NFLOG      all  --  *      !lo     0.0.0.0/0            0.0.0.0/0            owner UID match 2000
       {}      120 NFLOG      all  --  *      !lo     0.0.0.0/0            0.0.0.0/0            owner UID match 10190
       {}      0            all  --  *      !lo     0.0.0.0/0            0.0.0.0/0            owner UID match 90000-99999
      77     9000 oem_out    all  --  *      *       0.0.0.0/0            0.0.0.0/0
"""

class AndroidCounterTests(unittest.TestCase):
    def test_counts_only_the_observer_rules(self):
        self.assertEqual(module.parse_counters(LISTING.format(3, 2, 1)), [3, 2, 1])
        self.assertEqual(module.parse_counters(LISTING.format(0, 0, 0)), [0, 0, 0])

    def test_missing_rules_are_an_error(self):
        with self.assertRaises(ValueError):
            module.parse_counters("Chain OUTPUT (policy ACCEPT)\n pkts bytes target\n 5 9 oem_out all\n")

    def test_waits_for_root_but_never_goes_on_without_it(self):
        for users, tries in ((["", "2000\n", "0\n"], 3), (["2000\n"] * 10, 10)):
            answers = iter(users)
            with mock.patch.object(module.time, "sleep"), \
                 mock.patch.object(module, "adb", side_effect=lambda *a, **_: next(answers) if a[0] == "shell" else "") as adb:
                if users[-1] == "0\n":
                    module.become_root()
                else:
                    with self.assertRaises(SystemExit):
                        module.become_root()
                self.assertEqual(adb.call_args_list.count(mock.call("root", check=False)), tries)

    def test_reads_the_groups_of_a_process(self):
        status = "Name:\tapp\nGid:\t3003\t1\t1\t1\nGroups:\t9997 20148 50148 \nVmPeak:\t1 kB\n"
        self.assertEqual(module.groups(status), ["9997", "20148", "50148"])
        self.assertEqual(module.groups("Groups:\t\n"), [])

class AndroidControlTests(unittest.TestCase):
    def control(self, ready_after, patience):
        """Run the control on a device whose network is ready after some attempts. Returns who sent."""
        observer, senders = module.Observer.__new__(module.Observer), []
        observer.uid = "10148"
        observer.send = lambda user, name: senders.append(name) or name
        observer.looked_up = lambda name: len(senders) >= ready_after
        observer.packets = lambda label: {"iptables": [int(len(senders) >= ready_after), 0, 0]}
        with mock.patch.object(module.time, "monotonic", side_effect=range(1000)):
            observer.control(patience)
        return senders

    def test_waits_for_the_network_before_trying_as_the_app(self):
        self.assertEqual(self.control(1, 60), ["shell", "app"])
        self.assertEqual(self.control(3, 60), ["shell", "shell", "shell", "app"])

    def test_stops_waiting_when_the_network_never_comes(self):
        self.assertEqual(self.control(999, 3), ["shell", "shell", "shell", "app"])

if __name__ == "__main__":
    unittest.main()
