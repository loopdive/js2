// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#include "pipes.h"

#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>

#include "file-control.h"
#include "files.h"
#include "streams.h"

static struct guest_pipe *new_channel(void) {
  struct guest_pipe *pipe = calloc(1, sizeof(*pipe));
  if (pipe) pipe->limit = sizeof(pipe->bytes);
  return pipe;
}

struct guest_pipe *js2_new_pipe(void) {
  static uint64_t number;
  struct guest_pipe *pipe = new_channel();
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
  js2_stream_changed();
}

/** Connect a new open description. A dup shares the original one.
 * Hold one directory entry until the last peer leaves, even after unlink.
 * A writer can open and close before a sleeping reader gets the lock back. */
__wasi_errno_t js2_connect_fifo(struct file *file, __wasi_rights_t rights, __wasi_fdflags_t flags,
                                struct guest_pipe **result) {
  bool read = rights & __WASI_RIGHTS_FD_READ, write = rights & __WASI_RIGHTS_FD_WRITE;
  if (!read && !write) return __WASI_ERRNO_INVAL;
  struct guest_pipe *pipe = file->inode->channel;
  if (!read && (flags & __WASI_FDFLAGS_NONBLOCK) && (!pipe || !pipe->readers)) return __WASI_ERRNO_NXIO;
  if (!pipe) {
    pipe = new_channel();
    if (!pipe) return __WASI_ERRNO_NOMEM;
    file->inode->channel = pipe;
    file->opened++;
    pipe->entry = file;
  }
  pipe->readers += read;
  pipe->writers += write;
  pipe->reader_closed = !pipe->readers;
  pipe->writer_closed = !pipe->writers;
  if (pipe->readers && pipe->writers) {
    pipe->connections++;
    js2_stream_changed();
  } else if (!(flags & __WASI_FDFLAGS_NONBLOCK)) {
    uint64_t before = pipe->connections;
    while (pipe->connections == before) {
      int error = js2_wait_stream(flags);
      if (error) {
        js2_disconnect_fifo(pipe, rights);
        return error;
      }
    }
  }
  *result = pipe;
  return 0;
}

void js2_disconnect_fifo(struct guest_pipe *pipe, __wasi_rights_t rights) {
  if (rights & __WASI_RIGHTS_FD_READ) pipe->reader_closed = !--pipe->readers;
  if (rights & __WASI_RIGHTS_FD_WRITE) pipe->writer_closed = !--pipe->writers;
  if (!pipe->readers && !pipe->writers) {
    struct file *entry = pipe->entry;
    entry->inode->channel = NULL;
    entry->opened--;
    js2_release_file(entry);
    free(pipe);
  }
  js2_stream_changed();
}

static size_t smaller(size_t a, size_t b) { return a < b ? a : b; }

// Peek must see one consistent view. A private guest must reject an
// impossible WAITALL before consuming anything from the stream.
static int wait_for_view(struct guest_pipe *const *end, __wasi_fdflags_t mode,
                         const __wasi_iovec_t *parts, size_t count) {
  uint64_t wanted = 0;
  for (size_t i = 0; i < count; ++i) wanted += parts[i].buf_len;
#ifdef __wasm_atomics__
  if (wanted > sizeof((*end)->bytes)) wanted = sizeof((*end)->bytes);
#endif
  while (*end && (*end)->length < wanted && !(*end)->writer_closed) {
    int error = js2_wait_stream(mode);
    if (error) return error;
  }
  return 0;
}

// WAITALL may span multiple fills of the ring. Publish the new head and
// wake writers once per batch, even when readv supplies many short buffers.
struct cursor { size_t index, offset; };

static size_t read_available(struct guest_pipe *pipe, const __wasi_iovec_t *parts, size_t count,
                             struct cursor *at, bool peek) {
  size_t head = pipe->head, remaining = pipe->length;
  size_t offset = at->offset, i = at->index;
  for (; i < count; ++i) {
    const __wasi_iovec_t *part = &parts[i];
    if (!part->buf_len) continue;
    if (!remaining) break;
    uint8_t *dest = part->buf + offset;
    size_t wanted = part->buf_len - offset;
    size_t size = smaller(wanted, remaining);
    size_t first = smaller(size, sizeof(pipe->bytes) - head);
    memcpy(dest, pipe->bytes + head, first);
    if (size > first) memcpy(dest + first, pipe->bytes, size - first);
    head = (head + size) % sizeof(pipe->bytes);
    remaining -= size;
    if (size < wanted) {
      offset += size;
      break;
    }
    offset = 0;
  }
  *at = (struct cursor){i, offset};
  size_t copied = pipe->length - remaining;
  if (!copied) return 0;
  js2_pipe_node(pipe)->accessed = js2_now();
  if (!peek) {
    pipe->head = head;
    pipe->length = remaining;
    js2_stream_changed();
  }
  return copied;
}

__wasi_errno_t js2_pipe_read(int fd, struct guest_pipe *const *end, __wasi_fdflags_t mode,
                             const __wasi_iovec_t *parts, size_t count, __wasi_size_t *read, __wasi_riflags_t flags) {
  JS2_HOLD_OPEN(fd);
  *read = 0;
  bool peek = flags & MSG_PEEK;
  bool all = (flags & MSG_WAITALL) && !(mode & __WASI_FDFLAGS_NONBLOCK);
#ifdef __wasm_atomics__
  bool snapshot = peek;
#else
  bool snapshot = true;
#endif
  if (all && snapshot) {
    int error = wait_for_view(end, mode, parts, count);
    if (error) return error;
  }
  struct cursor at = {0};
  while (*end) {
    struct guest_pipe *pipe = *end;
    *read += read_available(pipe, parts, count, &at, peek);
    if (at.index == count || (*read && (!all || peek))) break;
    if (!*read && pipe->reset) {
      pipe->reset = false;
      return __WASI_ERRNO_CONNRESET;
    }
    if (pipe->writer_closed) break;
    int error = js2_wait_stream(mode);
    if (error) return *read ? 0 : error;
  }
  return 0;
}

// The physical ring stays put. Reducing the writable limit must neither
// move queued data nor change its wrap point. Both ends see the new space.
enum { ATOMIC_WRITE = 4096 };

int js2_pipe_resize(struct guest_pipe *pipe, int requested) {
  if (requested < 0) return js2_control_error(EINVAL);
  if ((size_t)requested > sizeof(pipe->bytes)) return js2_control_error(EPERM);
  uint32_t limit = ATOMIC_WRITE;
  while (limit < (uint32_t)requested) limit *= 2;
  if (limit < pipe->length) return js2_control_error(EBUSY);
  pipe->limit = limit;
  js2_stream_changed();
  return limit;
}

static size_t available_space(const struct guest_pipe *pipe) { return pipe->limit - pipe->length; }

__wasi_errno_t js2_pipe_write(int fd, struct guest_pipe *const *end, __wasi_fdflags_t flags,
                              const __wasi_ciovec_t *parts, size_t count, __wasi_size_t *written, bool atomic) {
  JS2_HOLD_OPEN(fd);
  // Apply the atomic write limit to the entire writev request, across all its buffers.
  uint64_t total = 0;
  for (size_t i = 0; i < count; i++) total += parts[i].buf_len;
  *written = 0;
  if (!total) return 0;
  size_t needed = atomic && total <= ATOMIC_WRITE ? (size_t)total : 1;
  while (*end && !(*end)->reader_closed && available_space(*end) < needed) {
    int error = js2_wait_stream(flags);
    if (error) return error;
  }
  struct guest_pipe *pipe = *end;
  if (!pipe || pipe->reader_closed) return __WASI_ERRNO_PIPE;
  size_t available = available_space(pipe);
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
  struct inode *node = js2_pipe_node(pipe);
  node->modified = node->changed = js2_now();
  js2_stream_changed();
  return 0;
}

bool js2_pipe_event(const struct guest_pipe *pipe, bool write, __wasi_event_t *event) {
  const bool closed = write ? pipe->reader_closed : pipe->writer_closed;
  size_t bytes = write ? available_space(pipe) : pipe->length;
  if (write && closed) bytes = 0;
  event->fd_readwrite.nbytes = bytes;
  if (closed) event->fd_readwrite.flags = __WASI_EVENTRWFLAGS_FD_READWRITE_HANGUP;
  return bytes || closed;
}
