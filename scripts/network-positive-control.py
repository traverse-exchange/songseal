"""Synthetic loopback and Unix IPC activity for the trace instrumentation gate."""
import socket
left, right = socket.socketpair()
left.send(b"synthetic")
right.recv(9)
left.close()
right.close()
probe = socket.socket()
probe.settimeout(1)
probe.connect_ex(("127.0.0.1", 1))
probe.close()
udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
udp.sendto(b"synthetic", ("127.0.0.1", 9))
udp.close()
