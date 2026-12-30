// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include "tree.h"
#include <wasi/api.h>

/** Shared by the two open ends, including all their duplicates. No path or host object. */
struct guest_pipe {
  struct inode inode;
  bool reader_closed, writer_closed, reset;
  uint32_t head, length;
  uint8_t bytes[65536];
};

struct guest_pipe *js2_new_pipe(void);
void js2_close_pipe(struct guest_pipe *pipe, bool writer);
__wasi_errno_t js2_pipe_read(int fd, struct guest_pipe *const *end, __wasi_fdflags_t mode,
                             const __wasi_iovec_t *parts, size_t count, __wasi_size_t *read, __wasi_riflags_t flags);
__wasi_errno_t js2_pipe_write(int fd, struct guest_pipe *const *end, __wasi_fdflags_t flags,
                              const __wasi_ciovec_t *parts, size_t count, __wasi_size_t *written, bool atomic);
bool js2_pipe_event(const struct guest_pipe *pipe, bool write, __wasi_event_t *event);
