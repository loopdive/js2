// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#include "pipes.h"

#include <stdlib.h>
#include <string.h>

#include "files.h"

struct guest_pipe *js2_new_pipe(void) {
  static uint64_t number;
  struct guest_pipe *pipe = calloc(1, sizeof(*pipe));
  if (pipe) {
    pipe->inode.number = ++number;
    pipe->inode.mode = 0600;
    pipe->inode.accessed = pipe->inode.modified = pipe->inode.changed = js2_now();
  }
  return pipe;
}

/** Called only when the last descriptor for this end goes away. */
void js2_close_pipe(struct guest_pipe *pipe, bool writer) {
  if (writer) pipe->writer_closed = true;
  else pipe->reader_closed = true;
  if (pipe->reader_closed && pipe->writer_closed) free(pipe);
}

// A blocked interpreter is also the only thread that could wake itself.
static __wasi_errno_t would_wait(__wasi_fdflags_t flags) {
  return flags & __WASI_FDFLAGS_NONBLOCK ? __WASI_ERRNO_AGAIN : __WASI_ERRNO_DEADLK;
}

static size_t smaller(size_t a, size_t b) { return a < b ? a : b; }

__wasi_errno_t js2_pipe_read(struct guest_pipe *pipe, __wasi_fdflags_t flags, const __wasi_iovec_t *parts,
                             size_t count, __wasi_size_t *read, bool peek) {
  *read = 0;
  size_t head = pipe->head, remaining = pipe->length;
  for (size_t i = 0; i < count; i++) {
    if (!parts[i].buf_len) continue;
    if (!remaining) {
      if (!*read && !pipe->writer_closed) return would_wait(flags);
      break;
    }
    const size_t size = smaller(parts[i].buf_len, remaining);
    const size_t first = smaller(size, sizeof(pipe->bytes) - head);
    memcpy(parts[i].buf, pipe->bytes + head, first);
    if (size > first) memcpy(parts[i].buf + first, pipe->bytes, size - first);
    head = (head + size) % sizeof(pipe->bytes);
    remaining -= size;
    *read += size;
  }
  if (!peek) {
    pipe->head = head;
    pipe->length = remaining;
  }
  if (*read) pipe->inode.accessed = js2_now();
  return 0;
}

__wasi_errno_t js2_pipe_write(struct guest_pipe *pipe, __wasi_fdflags_t flags, const __wasi_ciovec_t *parts,
                              size_t count, __wasi_size_t *written, bool atomic) {
  // Apply the atomic write limit to the entire writev request, across all its buffers.
  enum { ATOMIC_WRITE = 4096 };
  uint64_t total = 0;
  for (size_t i = 0; i < count; i++) total += parts[i].buf_len;
  *written = 0;
  if (!total) return 0;
  if (pipe->reader_closed) return __WASI_ERRNO_PIPE;
  size_t available = sizeof(pipe->bytes) - pipe->length;
  if (!available || (atomic && total <= ATOMIC_WRITE && total > available)) return would_wait(flags);
  for (size_t i = 0; i < count && available; i++) {
    if (!parts[i].buf_len) continue;
    const size_t tail = (pipe->head + pipe->length) % sizeof(pipe->bytes);
    const size_t size = smaller(parts[i].buf_len, available);
    const size_t first = smaller(size, sizeof(pipe->bytes) - tail);
    memcpy(pipe->bytes + tail, parts[i].buf, first);
    if (size > first) memcpy(pipe->bytes, parts[i].buf + first, size - first);
    pipe->length += size;
    available -= size;
    *written += size;
  }
  pipe->inode.modified = pipe->inode.changed = js2_now();
  return 0;
}

bool js2_pipe_event(const struct guest_pipe *pipe, bool write, __wasi_event_t *event) {
  const bool closed = write ? pipe->reader_closed : pipe->writer_closed;
  size_t bytes = write ? sizeof(pipe->bytes) - pipe->length : pipe->length;
  if (write && closed) bytes = 0;
  event->fd_readwrite.nbytes = bytes;
  if (closed) event->fd_readwrite.flags = __WASI_EVENTRWFLAGS_FD_READWRITE_HANGUP;
  return bytes || closed;
}
