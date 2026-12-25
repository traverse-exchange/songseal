#include <arpa/inet.h>
#include <fcntl.h>
#include <liburing.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static int complete(struct io_uring *ring) {
    struct io_uring_cqe *cqe;
    if (io_uring_submit(ring) != 1 || io_uring_wait_cqe(ring, &cqe) < 0) return -999;
    int result = cqe->res;
    io_uring_cqe_seen(ring, cqe);
    return result;
}
int main(int argc, char **argv) {
    (void)argv;
    struct io_uring ring;
    if (io_uring_queue_init(8, &ring, 0) < 0) {
        fputs("io_uring positive control could not initialize\n", stderr);
        return 1;
    }
    int status = 0;
    /* The classifier rejects a capture without socket activity, so include some
       synthetic local IPC to show that syscall tracing was live. */
    int pair[2];
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, pair) < 0) return 1;
    if (send(pair[0], "synthetic", 9, 0) != 9) status = 1;
    close(pair[0]);
    close(pair[1]);
    if (argc > 1) {
        int fd = socket(AF_INET, SOCK_STREAM, 0);
        if (fd < 0) return 1;
        struct sockaddr_in address = { .sin_family = AF_INET, .sin_port = htons(1), .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
        io_uring_prep_connect(io_uring_get_sqe(&ring), fd, (struct sockaddr *)&address, sizeof(address));
        (void)complete(&ring);
        close(fd);
    } else {
        char name[] = "/tmp/network-trace-uring-control-XXXXXX";
        int fd = mkstemp(name);
        if (fd < 0) return 1;
        const char message[] = "synthetic";
        char recovered[sizeof(message)] = {0};
        io_uring_prep_write(io_uring_get_sqe(&ring), fd, message, sizeof(message), 0);
        if (complete(&ring) != (int)sizeof(message)) status = 1;
        io_uring_prep_read(io_uring_get_sqe(&ring), fd, recovered, sizeof(recovered), 0);
        if (complete(&ring) != (int)sizeof(recovered) || memcmp(message, recovered, sizeof(message))) status = 1;
        close(fd);
        unlink(name);
    }
    io_uring_queue_exit(&ring);
    return status;
}
