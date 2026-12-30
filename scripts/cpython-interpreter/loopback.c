// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// An IPv4 namespace confined to this interpreter. A queued connection
// owns two pipe ends but needs no descriptor on the server until accept.
#include <sys/socket.h>
#include "streams.h"
#include "sockets.h"
#include "datagrams.h"
#include "files.h"
#include "pipes.h"

#include <arpa/inet.h>
#include <stdlib.h>
#include <string.h>

static struct guest_socket *bound;

static struct guest_socket *new_socket(int type) {
  static uint64_t number;
  struct guest_socket *socket = calloc(1, sizeof(*socket));
  if (socket) {
    socket->type = type;
    socket->local.sin_family = AF_INET;
    socket->inode.number = ++number;
    socket->inode.mode = 0600;
    socket->inode.accessed = socket->inode.modified = socket->inode.changed = js2_now();
  }
  return socket;
}

int socket(int family, int type, int protocol) {
  JS2_DESCRIPTORS();
  if (family != AF_INET) return socket_error(EAFNOSUPPORT);
  int kind = type & ~(SOCK_CLOEXEC | SOCK_NONBLOCK);
  if (kind != SOCK_STREAM && kind != SOCK_DGRAM) return socket_error(EPROTONOSUPPORT);
  if (protocol && protocol != (kind == SOCK_STREAM ? IPPROTO_TCP : IPPROTO_UDP)) return socket_error(EPROTONOSUPPORT);
  struct guest_socket *socket = new_socket(kind);
  if (!socket) return socket_error(ENOMEM);
  int fd = js2_attach_socket(socket, type & SOCK_NONBLOCK ? __WASI_FDFLAGS_NONBLOCK : 0);
  if (fd < 0) free(socket);
  return fd;
}

static void drop_peer(struct guest_socket *socket) {
  if (socket->last) js2_drop_datagrams(socket);
  if (socket->incoming) js2_close_pipe(socket->incoming, false);
  if (socket->outgoing) {
    // Loopback delivery is synchronous. Only a zero linger aborts a connection.
    if (socket->linger.l_onoff && !socket->linger.l_linger) socket->outgoing->reset = true;
    js2_close_pipe(socket->outgoing, true);
  }
  free(socket);
}

void js2_close_socket(struct guest_socket *socket) {
  struct guest_socket **entry = &bound;
  while (*entry && *entry != socket) entry = &(*entry)->next;
  if (*entry) *entry = socket->next;
  while (socket->waiting) {
    struct guest_socket *peer = socket->waiting;
    socket->waiting = peer->next;
    drop_peer(peer);
  }
  drop_peer(socket);
}

static bool matches(const struct sockaddr_in *bound, const struct sockaddr_in *address) {
  return bound->sin_port == address->sin_port &&
         (!bound->sin_addr.s_addr || !address->sin_addr.s_addr || bound->sin_addr.s_addr == address->sin_addr.s_addr);
}

static struct guest_socket *binding(const struct sockaddr_in *address, int type, bool reuse) {
  for (struct guest_socket *s = bound; s; s = s->next)
    if (s->type == type && matches(&s->local, address) && !(reuse && s->reuse)) return s;
  return NULL;
}

// Prefer a connected datagram socket for this sender over an unconnected
// one sharing its port. A specific binding wins over a wildcard on a tie.
struct guest_socket *js2_receiver(const struct sockaddr_in *dest, const struct sockaddr_in *source) {
  struct guest_socket *best = NULL;
  int score = -1;
  for (struct guest_socket *s = bound; s; s = s->next) {
    if (s->type != SOCK_DGRAM || !matches(&s->local, dest)) continue;
    if (s->remote.sin_port && !matches(&s->remote, source)) continue;
    int rank = (s->remote.sin_port ? 2 : 0) + (s->local.sin_addr.s_addr ? 1 : 0);
    if (rank > score) {
      best = s;
      score = rank;
    }
  }
  return best;
}

static int reserve(struct guest_socket *socket, struct sockaddr_in address) {
  if (socket->local.sin_port) return socket_error(EINVAL);
  if (address.sin_port) {
    bool reuse = socket->type == SOCK_DGRAM && socket->reuse;
    if (binding(&address, socket->type, reuse)) return socket_error(EADDRINUSE);
  } else {
    static uint16_t port = 49152;
    // The guest descriptor table has fewer slots than the ephemeral port range.
    do {
      address.sin_port = htons(port++);
      if (!port) port = 49152;
    } while (binding(&address, socket->type, false));
  }
  socket->local = address;
  socket->next = bound;
  bound = socket;
  return 0;
}

static int ipv4(const struct sockaddr *address, socklen_t length, struct sockaddr_in *result) {
  if (!address) return socket_error(EFAULT);
  if (length < sizeof(*result)) return socket_error(EINVAL);
  if (address->sa_family != AF_INET) return socket_error(EAFNOSUPPORT);
  memcpy(result, address, sizeof(*result));
  return 0;
}

static bool reachable(const struct sockaddr_in *address) {
  return !address->sin_addr.s_addr || (ntohl(address->sin_addr.s_addr) >> 24) == 127;
}

int js2_endpoint(const struct sockaddr *address, socklen_t length, struct sockaddr_in *result) {
  if (ipv4(address, length, result)) return -1;
  if (!reachable(result)) return socket_error(ENETUNREACH);
  if (!result->sin_addr.s_addr) result->sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  return 0;
}

int js2_bind_sender(struct guest_socket *socket) {
  if (!socket->local.sin_port && reserve(socket, socket->local)) return -1;
  if (!socket->local.sin_addr.s_addr) socket->local.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  return 0;
}

int bind(int fd, const struct sockaddr *address, socklen_t length) {
  JS2_DESCRIPTORS();
  struct guest_socket *socket = js2_open_socket(fd, NULL);
  struct sockaddr_in local;
  if (!socket || ipv4(address, length, &local)) return -1;
  if (!reachable(&local)) return socket_error(EADDRNOTAVAIL);
  return reserve(socket, local);
}

int listen(int fd, int backlog) {
  JS2_DESCRIPTORS();
  struct guest_socket *socket = js2_open_socket(fd, NULL);
  if (!socket) return -1;
  if (socket->type != SOCK_STREAM) return socket_error(EOPNOTSUPP);
  if (socket->remote.sin_port) return socket_error(EINVAL);
  if (!socket->local.sin_port && reserve(socket, socket->local)) return -1;
  socket->backlog = backlog < 1 ? 1 : backlog > SOMAXCONN ? SOMAXCONN : backlog;
  return 0;
}

int connect(int fd, const struct sockaddr *address, socklen_t length) {
  JS2_DESCRIPTORS();
  struct guest_socket *client = js2_open_socket(fd, NULL);
  struct sockaddr_in remote;
  if (!client || js2_endpoint(address, length, &remote)) return -1;
  if (client->type == SOCK_DGRAM) {
    if (!remote.sin_port) return socket_error(EINVAL);
    if (js2_bind_sender(client)) return -1;
    client->remote = remote;
    return 0;
  }
  if (client->remote.sin_port || client->backlog) return socket_error(EISCONN);
  struct guest_socket *listener = binding(&remote, SOCK_STREAM, false);
  if (!listener || listener->pending >= listener->backlog) return socket_error(ECONNREFUSED);
  if (js2_bind_sender(client)) return -1;

  struct guest_socket *peer = new_socket(SOCK_STREAM);
  struct guest_pipe *incoming = js2_new_pipe(), *outgoing = js2_new_pipe();
  if (!peer || !incoming || !outgoing) {
    free(peer);
    free(incoming);
    free(outgoing);
    return socket_error(ENOMEM);
  }
  peer->linger = listener->linger;
  peer->local = client->remote = remote;
  peer->remote = client->local;
  peer->incoming = client->outgoing = outgoing;
  peer->outgoing = client->incoming = incoming;
  struct guest_socket **tail = &listener->waiting;
  while (*tail) tail = &(*tail)->next;
  *tail = peer;
  listener->pending++;
  js2_stream_changed();
  return 0;
}

void js2_copy_address(const struct sockaddr_in *from, struct sockaddr *to, socklen_t *length) {
  memcpy(to, from, *length < sizeof(*from) ? *length : sizeof(*from));
  *length = sizeof(*from);
}

int getsockname(int fd, struct sockaddr *address, socklen_t *length) {
  JS2_DESCRIPTORS();
  const struct guest_socket *socket = js2_open_socket(fd, NULL);
  if (!socket) return -1;
  js2_copy_address(&socket->local, address, length);
  return 0;
}

int getpeername(int fd, struct sockaddr *address, socklen_t *length) {
  JS2_DESCRIPTORS();
  const struct guest_socket *socket = js2_open_socket(fd, NULL);
  if (!socket) return -1;
  if (!socket->remote.sin_port || (socket->incoming && socket->incoming->reset)) return socket_error(ENOTCONN);
  js2_copy_address(&socket->remote, address, length);
  return 0;
}

int accept4(int fd, struct sockaddr *address, socklen_t *length, int flags) {
  JS2_DESCRIPTORS();
  __wasi_fdflags_t mode;
  struct guest_socket *listener = js2_open_socket(fd, &mode);
  if (!listener) return -1;
  if (!listener->backlog || flags & ~(SOCK_NONBLOCK | SOCK_CLOEXEC)) return socket_error(EINVAL);
  if (address && !length) return socket_error(EFAULT);
  while (!listener->waiting) {
    int error = js2_wait_fd(fd, mode);
    if (error) return socket_error(error);
  }
  struct guest_socket *peer = listener->waiting;
  int result = js2_attach_socket(peer, flags & SOCK_NONBLOCK ? __WASI_FDFLAGS_NONBLOCK : 0);
  if (result < 0) return -1;
  listener->waiting = peer->next;
  listener->pending--;
  peer->next = NULL;
  if (address) js2_copy_address(&peer->remote, address, length);
  return result;
}

int accept(int fd, struct sockaddr *address, socklen_t *length) {
  return accept4(fd, address, length, 0);
}
