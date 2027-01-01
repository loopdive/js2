// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include "tree.h"
#include <wasi/api.h>

/** One buffer shared by pipe, socket or FIFO endpoints in the guest. */
struct guest_pipe {
  struct inode inode;
  struct file *entry; // held open by a named pipe only
  unsigned readers, writers;
  uint64_t connections;
  bool reader_closed, writer_closed, reset;
  uint32_t head, length, limit;
  uint8_t bytes[65536];
};

static inline struct inode *js2_pipe_node(struct guest_pipe *pipe) {
  return pipe->entry ? pipe->entry->inode : &pipe->inode;
}
__wasi_errno_t js2_connect_fifo(struct file *file, __wasi_rights_t rights, __wasi_fdflags_t flags,
                                struct guest_pipe **result);
void js2_disconnect_fifo(struct guest_pipe *pipe, __wasi_rights_t rights);
struct guest_pipe *js2_new_pipe(void);
int js2_pipe_resize(struct guest_pipe *pipe, int requested);
void js2_close_pipe(struct guest_pipe *pipe, bool writer);
__wasi_errno_t js2_pipe_read(int fd, struct guest_pipe *const *end, __wasi_fdflags_t mode,
                             const __wasi_iovec_t *parts, size_t count, __wasi_size_t *read, __wasi_riflags_t flags);
__wasi_errno_t js2_pipe_write(int fd, struct guest_pipe *const *end, __wasi_fdflags_t flags,
                              const __wasi_ciovec_t *parts, size_t count, __wasi_size_t *written, bool atomic);
bool js2_pipe_event(const struct guest_pipe *pipe, bool write, __wasi_event_t *event);
