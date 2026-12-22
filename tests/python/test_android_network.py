import importlib.util
import unittest
from pathlib import Path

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

    def test_lookups_are_matched_by_whole_user_id(self):
        dump = "time=1 uid=10190 pid=5 a\ntime=2 uid=101905 pid=6 b\ntime=3 uid=1019 pid=7 c\n"
        self.assertEqual(module.find_lookups(dump, "10190"), {"time=1 uid=10190 pid=5 a"})

if __name__ == "__main__":
    unittest.main()
