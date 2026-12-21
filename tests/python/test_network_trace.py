import importlib.util
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("classifier", Path(__file__).resolve().parents[2] / "scripts/classify-network-trace.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class NetworkTraceTests(unittest.TestCase):
    def check(self, name, args, expected, result="1"):
        self.assertEqual(module.classify_call(name, args, result), expected)

    def test_zero_copy_output_descriptor_and_accept_peer(self):
        self.check("splice", "3<pipe:[123]>, NULL, 4<TCP:[127.0.0.1:1->192.0.2.1:443]>, NULL, 4, 0", "nonloopback")
        self.check("tee", "3<pipe:[123]>, 4<TCP:[127.0.0.1:1->192.0.2.1:443]>, 4, 0", "nonloopback")
        self.check("accept4", "3<TCP:[127.0.0.1:1]>, NULL, NULL, 0", "loopback", "4<TCP:[127.0.0.1:1->127.0.0.1:2]>")
        self.check("unknown_transport", "1, 2, 3", "unresolved")

    def test_connected_unix_send_without_address(self):
        self.check("sendmsg", '15<UNIX-STREAM:[111->222]>, {msg_name=NULL, msg_iov=[{iov_base=""..., iov_len=8}]}', "unix-ipc")

    def test_connected_loopback_write(self):
        self.check("write", '9<TCP:[127.0.0.1:1000->127.0.0.1:1001]>, ""..., 10', "loopback")

    def test_connected_external_write_is_rejected(self):
        self.check("write", '9<TCP:[127.0.0.1:1000->192.0.2.1:443]>, ""..., 10', "nonloopback")

    def test_udp_dns_destination_is_rejected_even_when_send_failed(self):
        self.check("sendto", '4<UDP:[123]>, ""..., 1, 0, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("192.0.2.1")}, 16', "nonloopback", "-1 ENETUNREACH")

    def test_ipv6_and_mapped_loopback(self):
        self.check("connect", '7<TCPv6:[123]>, {sa_family=AF_INET6, sin6_port=htons(1), inet_pton(AF_INET6, "::1", &sin6_addr)}, 28', "loopback")
        self.check("connect", '7<TCPv6:[123]>, {sa_family=AF_INET6, sin6_port=htons(1), inet_pton(AF_INET6, "::ffff:127.0.0.1", &sin6_addr)}, 28', "loopback")

    def test_unknown_descriptor_and_async_io_do_not_pass(self):
        self.check("sendmsg", "15, {msg_name=NULL}", "unresolved")
        self.check("write", '7<socket:[123]>, ""..., 4', "unresolved")
        self.check("io_uring_enter", "4, 1, 1, 0, NULL, 0", "unsupported-async-io")

    def test_local_file_and_netlink_are_distinguished(self):
        self.check("write", '4</tmp/synthetic>, ""..., 4', "non-network-fd")
        self.check("sendto", '4<NETLINK:[ROUTE:123]>, ""..., 4, 0, NULL, 0', "kernel-netlink")

    def test_multicast_join_and_unknown_socket_family_do_not_pass(self):
        self.check("setsockopt", "4, SOL_IP, IP_ADD_MEMBERSHIP, 0x1234, 8", "unresolved")
        self.check("socket", "AF_PACKET, SOCK_RAW, 0", "unresolved")

    def report(self, trace):
        with tempfile.TemporaryDirectory(prefix="songseal-trace-test-") as directory:
            Path(directory, "trace.123").write_text(trace, encoding="utf-8")
            return module.classify_directory(directory)

    def test_complete_capture_with_resumed_call(self):
        report = self.report('1.000 execve(""..., 0x123, 0x456) = 0\n1.100 sendmsg(15<UNIX-STREAM:[1->2]>, {msg_name=NULL}, 0 <unfinished ...>\n1.200 <... sendmsg resumed>) = 8\n1.300 +++ exited with 0 +++\n')
        self.assertTrue(report["passed"], report)

    def test_incomplete_or_detached_capture_does_not_pass(self):
        for trace in ['sendmsg(15, 0x123, 0 <unfinished ...>\n',
                      'strace: Process 123 detached\n',
                      '1.1 execve(""..., 0x1, 0x2) = 0\n']:
            self.assertFalse(self.report(trace)["passed"])

if __name__ == "__main__":
    unittest.main()
