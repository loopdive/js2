// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include "sockets.h"

size_t js2_next_packet_size(const struct guest_socket *socket);
void js2_drop_datagrams(struct guest_socket *socket);
__wasi_errno_t js2_send_packet(struct guest_socket *sender, const struct sockaddr_in *dest,
                               const __wasi_ciovec_t *parts, size_t count, __wasi_size_t *written);
__wasi_errno_t js2_recv_packet(int fd, struct guest_socket *socket, __wasi_fdflags_t mode, const __wasi_iovec_t *parts,
                               size_t count, __wasi_riflags_t flags, __wasi_size_t *read, __wasi_roflags_t *out,
                               struct sockaddr_in *source);
