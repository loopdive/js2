// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// One message per send, including empty messages. A receiver owns a bounded
// circular queue, so no reference to the sender survives the call.
#include "streams.h"
#include "datagrams.h"
#include <arpa/inet.h>
#include <stdlib.h>
#include <string.h>

struct datagram {
  struct datagram *next;
  struct sockaddr_in source;
  size_t size;
  uint8_t bytes[];
};

size_t js2_next_packet_size(const struct guest_socket *socket) {
  return socket->last ? socket->last->next->size : 0;
}

static void discard(struct guest_socket *socket) {
  struct datagram *first = socket->last->next;
  if (first == socket->last) socket->last = NULL;
  else socket->last->next = first->next;
  socket->queued -= sizeof(*first) + first->size;
  free(first);
}

void js2_drop_datagrams(struct guest_socket *socket) {
  while (socket->last) discard(socket);
}

__wasi_errno_t js2_send_packet(struct guest_socket *sender, const struct sockaddr_in *dest,
                               const __wasi_ciovec_t *parts, size_t count, __wasi_size_t *written) {
  if (!dest->sin_port) return __WASI_ERRNO_INVAL;
  size_t size = 0;
  for (size_t i = 0; i < count; ++i) {
    // IPv4 and UDP headers take 20 + 8 bytes of the 16-bit IP length.
    if (parts[i].buf_len > 65507 - size) return __WASI_ERRNO_MSGSIZE;
    size += parts[i].buf_len;
  }
  if (!sender->local.sin_port && js2_bind_sender(sender)) return errno;
  struct sockaddr_in source = sender->local;
  if (!source.sin_addr.s_addr) source.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  struct guest_socket *receiver = js2_receiver(dest, &source);
  *written = size;
  // UDP does not signal delivery. Drop packets for absent or full receivers.
  if (!receiver || receiver->queued + size > 65536) return 0;
  struct datagram *packet = malloc(sizeof(*packet) + size);
  if (!packet) return __WASI_ERRNO_NOMEM;
  packet->size = size;
  packet->source = source;
  size_t offset = 0;
  for (size_t i = 0; i < count; ++i) {
    if (parts[i].buf_len) memcpy(packet->bytes + offset, parts[i].buf, parts[i].buf_len);
    offset += parts[i].buf_len;
  }
  packet->next = receiver->last ? receiver->last->next : packet;
  if (receiver->last) receiver->last->next = packet;
  receiver->last = packet;
  receiver->queued += sizeof(*packet) + size;
  js2_stream_changed();
  return 0;
}

__wasi_errno_t js2_recv_packet(int fd, struct guest_socket *socket, __wasi_fdflags_t mode, const __wasi_iovec_t *parts,
                               size_t count, __wasi_riflags_t flags, __wasi_size_t *read, __wasi_roflags_t *out,
                               struct sockaddr_in *source) {
  while (!socket->last) {
    int error = js2_wait_fd(fd, mode);
    if (error) return error;
  }
  const struct datagram *packet = socket->last->next;
  size_t offset = 0;
  for (size_t i = 0; i < count && offset < packet->size; ++i) {
    size_t size = packet->size - offset;
    if (size > parts[i].buf_len) size = parts[i].buf_len;
    if (size) memcpy(parts[i].buf, packet->bytes + offset, size);
    offset += size;
  }
  if (source) *source = packet->source;
  *read = offset;
  *out = offset < packet->size ? __WASI_ROFLAGS_RECV_DATA_TRUNCATED : 0;
  if (!(flags & MSG_PEEK)) discard(socket);
  return 0;
}

ssize_t sendto(int fd, const void *data, size_t size, int flags, const struct sockaddr *address, socklen_t length) {
  JS2_DESCRIPTORS();
  struct guest_socket *socket = js2_open_socket(fd, NULL);
  if (!socket) return -1;
  if (!address || socket->type == SOCK_STREAM) return send(fd, data, size, flags);
  if (flags) return socket_error(EINVAL);
  struct sockaddr_in dest;
  if (js2_endpoint(address, length, &dest)) return -1;
  const __wasi_ciovec_t part = {.buf = data, .buf_len = size};
  __wasi_size_t written;
  int error = js2_send_packet(socket, &dest, &part, 1, &written);
  return error ? socket_error(error) : (ssize_t)written;
}

ssize_t recvfrom(int fd, void *data, size_t size, int flags, struct sockaddr *address, socklen_t *length) {
  JS2_DESCRIPTORS();
  __wasi_fdflags_t mode;
  struct guest_socket *socket = js2_open_socket(fd, &mode);
  if (!socket) return -1;
  if (address && !length) return socket_error(EFAULT);
  if (socket->type == SOCK_STREAM) {
    struct sockaddr_in remote = socket->remote;
    ssize_t result = recv(fd, data, size, flags);
    if (result >= 0 && address) js2_copy_address(&remote, address, length);
    return result;
  }
  if (flags & ~(MSG_PEEK | MSG_WAITALL)) return socket_error(EINVAL);
  const __wasi_iovec_t part = {.buf = data, .buf_len = size};
  __wasi_size_t read;
  __wasi_roflags_t out;
  struct sockaddr_in source;
  int error = js2_recv_packet(fd, socket, mode, &part, 1, flags, &read, &out, &source);
  if (error) return socket_error(error);
  if (address) js2_copy_address(&source, address, length);
  return read;
}
