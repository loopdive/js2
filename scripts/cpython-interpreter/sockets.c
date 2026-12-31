// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// libc socket options, WASI stream I/O and poll readiness share the open description.
#include <sys/socket.h>
#include "streams.h"
#include "sockets.h"
#include "datagrams.h"
#include "pipes.h"
#include "rust-calls.h"

#include <limits.h>
#include <string.h>

static int option(void *to, socklen_t *length, const void *value, size_t size) {
  if (*length > size) *length = size;
  memcpy(to, value, *length);
  return 0;
}

int getsockopt(int fd, int level, int name, void *value, socklen_t *length) {
  JS2_DESCRIPTORS();
  const struct guest_socket *socket = js2_open_socket(fd, NULL);
  if (!socket) return -1;
  if (level != SOL_SOCKET) return socket_error(ENOPROTOOPT);
  int result;
  switch (name) {
    case SO_TYPE: result = socket->type; break;
    case SO_DOMAIN: result = AF_INET; break;
    case SO_PROTOCOL: result = socket->type == SOCK_STREAM ? IPPROTO_TCP : IPPROTO_UDP; break;
    case SO_ACCEPTCONN: result = socket->backlog != 0; break;
    case SO_LINGER: return option(value, length, &socket->linger, sizeof(socket->linger));
    case SO_ERROR:
      result = socket->incoming && socket->incoming->reset ? ECONNRESET : 0;
      if (result) socket->incoming->reset = false;
      break;
    case SO_REUSEADDR: result = socket->reuse; break;
    default: return socket_error(ENOPROTOOPT);
  }
  return option(value, length, &result, sizeof(result));
}

int setsockopt(int fd, int level, int name, const void *value, socklen_t length) {
  JS2_DESCRIPTORS();
  struct guest_socket *socket = js2_open_socket(fd, NULL);
  if (!socket) return -1;
  if (level != SOL_SOCKET) return socket_error(ENOPROTOOPT);
  if (name == SO_LINGER) {
    if (!value || length < sizeof(socket->linger)) return socket_error(EINVAL);
    memcpy(&socket->linger, value, sizeof(socket->linger));
    return 0;
  }
  if (name != SO_REUSEADDR) return socket_error(ENOPROTOOPT);
  if (!value || length < sizeof(int)) return socket_error(EINVAL);
  int reuse;
  memcpy(&reuse, value, sizeof(reuse));
  socket->reuse = reuse != 0;
  return 0;
}

__wasi_errno_t __wasi_sock_accept(__wasi_fd_t fd, __wasi_fdflags_t flags, __wasi_fd_t *accepted) {
  if (flags & ~__WASI_FDFLAGS_NONBLOCK) return __WASI_ERRNO_INVAL;
  int result = accept4(fd, NULL, NULL, flags ? SOCK_NONBLOCK : 0);
  if (result < 0) return errno;
  *accepted = result;
  return 0;
}

__wasi_errno_t __wasi_sock_recv(__wasi_fd_t fd, const __wasi_iovec_t *parts, size_t count,
                                __wasi_riflags_t flags, __wasi_size_t *read, __wasi_roflags_t *out) {
  JS2_DESCRIPTORS();
  __wasi_fdflags_t mode;
  struct guest_socket *socket = js2_open_socket(fd, &mode);
  if (!socket) return errno;
  if (count > IOV_MAX || flags & ~(MSG_PEEK | MSG_WAITALL)) return __WASI_ERRNO_INVAL;
  *read = 0;
  *out = 0;
  if (socket->type == SOCK_DGRAM) return js2_recv_packet(fd, socket, mode, parts, count, flags, read, out, NULL);
  if (!socket->remote.sin_port) return __WASI_ERRNO_NOTCONN;
  return js2_pipe_read(fd, &socket->incoming, mode, parts, count, read, flags);
}

__wasi_errno_t __wasi_sock_send(__wasi_fd_t fd, const __wasi_ciovec_t *parts, size_t count,
                                __wasi_siflags_t flags, __wasi_size_t *written) {
  JS2_DESCRIPTORS();
  __wasi_fdflags_t mode;
  struct guest_socket *socket = js2_open_socket(fd, &mode);
  if (!socket) return errno;
  if (count > IOV_MAX || flags) return __WASI_ERRNO_INVAL;
  if (!socket->remote.sin_port) return __WASI_ERRNO_NOTCONN;
  if (socket->type == SOCK_DGRAM) return js2_send_packet(socket, &socket->remote, parts, count, written);
  if (!socket->outgoing) return __WASI_ERRNO_PIPE;
  return js2_pipe_write(fd, &socket->outgoing, mode, parts, count, written, false);
}

__wasi_errno_t __wasi_sock_shutdown(__wasi_fd_t fd, __wasi_sdflags_t how) {
  JS2_DESCRIPTORS();
  struct guest_socket *socket = js2_open_socket(fd, NULL);
  if (!socket) return errno;
  if (socket->type != SOCK_STREAM) return __WASI_ERRNO_NOTSUP;
  if (!how || how & ~SHUT_RDWR) return __WASI_ERRNO_INVAL;
  if (!socket->remote.sin_port) return __WASI_ERRNO_NOTCONN;
  if ((how & SHUT_RD) && socket->incoming) {
    js2_close_pipe(socket->incoming, false);
    socket->incoming = NULL;
  }
  if ((how & SHUT_WR) && socket->outgoing) {
    js2_close_pipe(socket->outgoing, true);
    socket->outgoing = NULL;
  }
  return 0;
}

bool js2_socket_event(struct guest_socket *socket, bool write, __wasi_event_t *event) {
  if (socket->type == SOCK_DGRAM) return write || socket->last;
  if (socket->backlog) return !write && socket->pending;
  const struct guest_pipe *pipe = write ? socket->outgoing : socket->incoming;
  if (pipe) return js2_pipe_event(pipe, write, event);
  event->fd_readwrite.flags = __WASI_EVENTRWFLAGS_FD_READWRITE_HANGUP;
  return true;
}

DIRECT(sock_accept) DIRECT(sock_recv) DIRECT(sock_send) DIRECT(sock_shutdown)
