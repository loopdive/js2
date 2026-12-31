// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include "tree.h"
#include <errno.h>
#include <netinet/in.h>
#include <wasi/api.h>

// A bound endpoint is on the guest's port list. An unaccepted peer is on its listener's FIFO instead.
struct guest_socket {
  struct inode inode;
  struct sockaddr_in local, remote;
  struct guest_socket *next, *waiting;
  int type;
  unsigned backlog, pending;
  struct datagram *last;
  size_t queued;
  bool reuse;
  struct linger linger;
  struct guest_pipe *incoming, *outgoing;
};

int js2_attach_socket(struct guest_socket *socket, __wasi_fdflags_t flags);
struct guest_socket *js2_open_socket(int fd, __wasi_fdflags_t *flags);
void js2_close_socket(struct guest_socket *socket);
bool js2_socket_event(struct guest_socket *socket, bool write, __wasi_event_t *event);

int js2_endpoint(const struct sockaddr *address, socklen_t length, struct sockaddr_in *result);
void js2_copy_address(const struct sockaddr_in *from, struct sockaddr *to, socklen_t *length);
struct guest_socket *js2_receiver(const struct sockaddr_in *dest, const struct sockaddr_in *source);
int js2_bind_sender(struct guest_socket *socket);

static inline int socket_error(int error) {
  errno = error;
  return -1;
}
