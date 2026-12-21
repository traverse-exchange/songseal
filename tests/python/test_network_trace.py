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


    def test_empty_accept_and_terminated_nonnetwork_wait(self):
        self.check("accept", "7<TCP:[127.0.0.1:1]>, NULL, NULL", "accept-empty", "-1 EAGAIN (Resource temporarily unavailable)")
        report = self.report('1.0 execve(""..., 0x1, 0x2) = 0\n1.1 socketpair(AF_UNIX, SOCK_STREAM, 0, [3,4]) = 0\n1.2 wait4(123, <unfinished ...>) = ?\n1.3 +++ exited with 0 +++\n')
        self.assertTrue(report["passed"], report)

    def async_report(self, mutate=None, expected_count=1):
        import json
        rows = [
            {"event":"observer-start"}, {"event":"exec","tid":123,"pid":123},
            {"event":"ring","tid":123,"fd":22,"ctx":"abc","flags":0},
            {"event":"enter","tid":123,"fd":22,"requested":1,"known":1,"ctx":"abc"},
            {"event":"submit","ctx":"abc","request":"def","generation":1,"opcode":23},
            {"event":"file","request":"def","generation":1,"mode":0o100600},
            {"event":"observer-complete"},
        ]
        stderr = ""
        if mutate:
            mutation = mutate(rows)
            stderr = mutation if isinstance(mutation, str) else ""
        with tempfile.TemporaryDirectory(prefix="songseal-async-proof-") as directory:
            root = Path(directory)
            (root / "uring-ready.json").write_text(json.dumps({"ready":True,"method":"systemd-notify"}))
            (root / "uring-service.txt").write_text("Result=success\nExecMainStatus=0\n")
            (root / "uring.stderr").write_text(stderr)
            (root / "uring.jsonl").write_text("\n".join(json.dumps(x) for x in rows))
            return module.validate_uring_evidence(directory, [(123,22)], expected_count, [(123,22,1)])

    def test_kernel_metadata_accounts_for_regular_file_async_write(self):
        result = self.async_report()
        self.assertTrue(result["passed"], result)

    def test_async_socket_opcode_is_rejected(self):
        result = self.async_report(lambda rows: rows[4].update(opcode=16))
        self.assertFalse(result["passed"])
        self.assertIn("Unqualified async opcode: 16", result["errors"])

    def test_async_epoll_registration_is_accounted_without_file_identity(self):
        def epoll(rows):
            rows[4].update(opcode=29)
            rows.pop(5)
        self.assertTrue(self.async_report(epoll)["passed"])

    def test_async_messages_connections_and_new_opcodes_are_rejected(self):
        for opcode in (6, 9, 10, 13, 26, 27, 30, 45, 47, 255):
            self.assertFalse(self.async_report(lambda rows: rows[4].update(opcode=opcode))["passed"], opcode)

    def interrupted(self, call, ending="+++ killed by SIGKILL +++"):
        return self.report('1.0 execve(""..., 0x1, 0x2) = 0\n1.1 socketpair(AF_UNIX, SOCK_STREAM, 0, [3,4]) = 0\n1.2 ' + call + "\n" + ending + "\n")

    def test_calls_interrupted_by_termination_are_judged_on_entry(self):
        for call in ('recvmsg(3<UNIX-STREAM:[1->2]>,  <unfinished ...>) = ?',
                     'sendto(3<UNIX-STREAM:[1->2]>, ""..., 4, 0, NULL, 0 <unfinished ...>',
                     'close(5</tmp/synthetic> <unfinished ...>) = ?'):
            self.assertTrue(self.interrupted(call)["passed"], call)
        for call in ('connect(3<TCP:[9]>, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("192.0.2.1")}, 16 <unfinished ...>) = ?',
                     'sendmsg(3,  <unfinished ...>) = ?',
                     'io_uring_enter(4, 1, 1, 0, NULL, 0 <unfinished ...>) = ?'):
            self.assertFalse(self.interrupted(call)["passed"], call)

    def cut_short(self, call, exits, ending="+++ killed by SIGKILL +++", stderr=""):
        import json
        rows = [{"event":"observer-start"}, {"event":"exec","tid":123,"pid":123},
                *[{"event":"thread-exit","tid":tid,"outbound":count} for tid, count in exits],
                {"event":"observer-complete"}]
        with tempfile.TemporaryDirectory(prefix="songseal-cut-short-") as directory:
            root = Path(directory)
            (root / "trace.123").write_text(
                '1.0 execve(""..., 0x1, 0x2) = 0\n1.1 socketpair(AF_UNIX, SOCK_STREAM, 0, [3,4]) = 0\n'
                '1.2 sendto(3<UNIX-STREAM:[1->2]>, ""..., 1, 0, NULL, 0) = 1\n1.3 ' + call + "\n1.4 " + ending + "\n")
            (root / "uring-ready.json").write_text(json.dumps({"ready":True,"method":"systemd-notify"}))
            (root / "uring-service.txt").write_text("Result=success\nExecMainStatus=0\n")
            (root / "uring.stderr").write_text(stderr)
            (root / "uring.jsonl").write_text("\n".join(json.dumps(x) for x in rows))
            return module.classify_directory(directory)

    def test_undecodable_final_call_passes_only_when_kernel_shows_it_never_ran(self):
        for call in ('???( <unfinished ...>', '???()                 = ?',
                     'sendto(15, 0x7f, 4, 0, NULL, 0 <unfinished ...>',
                     'write(140245, "", 0) = ?', 'sendto(15, 0x7f, 4, 0, NULL, 0) = ? <unavailable>',
                     'syscall_0xfffffffffffffff5(0x1, 0x9 <unfinished ...>'):
            for ending in ("+++ killed by SIGKILL +++", "+++ exited with 0 +++"):
                report = self.cut_short(call, [(123, 1)], ending)
                self.assertTrue(report["passed"], (call, report["errors"]))
                self.assertEqual(report["counts"]["never-started"], 1)
            # The kernel saw one more outbound call than strace decoded.
            self.assertFalse(self.cut_short(call, [(123, 2)])["passed"], call)
            # Missing, ambiguous, or unreliable kernel evidence.
            self.assertFalse(self.cut_short(call, [])["passed"], call)
            self.assertFalse(self.cut_short(call, [(456, 1)])["passed"], call)
            self.assertFalse(self.cut_short(call, [(123, 1), (123, 1)])["passed"], call)
            self.assertFalse(self.cut_short(call, [(123, 1)], stderr="Lost 1 events")["passed"], call)
            # Not the final call of the thread.
            self.assertFalse(self.cut_short(call, [(123, 1)], 'close(3</tmp/x>) = 0\n1.5 +++ exited with 0 +++')["passed"], call)
            self.assertFalse(self.cut_short(call, [(123, 1)], "")["passed"], call)

    def test_kernel_evidence_never_excuses_an_external_or_completed_call(self):
        external = 'connect(3<TCP:[9]>, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("192.0.2.1")}, 16 <unfinished ...>'
        self.assertFalse(self.cut_short(external, [(123, 1)])["passed"])
        self.assertFalse(self.cut_short('sendto(15, 0x7f, 4, 0, NULL, 0) = 4', [(123, 1)])["passed"])

    def test_undecodable_final_call_without_an_observer_does_not_pass(self):
        self.assertFalse(self.interrupted('???( <unfinished ...>')["passed"])

    def test_restarted_call_is_not_mistaken_for_a_final_call(self):
        report = self.report('1.0 execve(""..., 0x1, 0x2) = 0\n1.1 socketpair(AF_UNIX, SOCK_STREAM, 0, [3,4]) = 0\n'
                             '1.2 recvmsg(3<UNIX-STREAM:[1->2]>, 0x1, 0) = ? ERESTARTSYS (To be restarted if SA_RESTART is set)\n'
                             '--- SIGCHLD {si_signo=SIGCHLD} ---\n1.3 close(3</tmp/x>) = 0\n1.4 +++ exited with 0 +++\n')
        self.assertTrue(report["passed"], report)

    def test_unfinished_call_without_termination_does_not_pass(self):
        report = self.interrupted('recvmsg(3<UNIX-STREAM:[1->2]>,  <unfinished ...>', "")
        self.assertFalse(report["passed"])

    def test_async_socket_descriptor_is_not_misclassified_as_file(self):
        self.assertFalse(self.async_report(lambda rows: rows[5].update(mode=0o140600))["passed"])

    def test_lost_events_and_incomplete_kernel_observation_fail(self):
        self.assertFalse(self.async_report(lambda rows: "Lost 1 events")["passed"])
        self.assertFalse(self.async_report(lambda rows: rows.pop())["passed"])
        self.assertFalse(self.async_report(expected_count=2)["passed"])

    def test_unknown_ring_reference_and_missing_file_identity_fail(self):
        self.assertFalse(self.async_report(lambda rows: rows[3].update(known=0))["passed"])
        def remove_file(rows):
            rows.pop(5)
        self.assertFalse(self.async_report(remove_file)["passed"])


if __name__ == "__main__":
    unittest.main()
