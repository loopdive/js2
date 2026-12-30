// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#include "copy-range.h"
#include "files.h"
#include "tree.h"

#include <errno.h>
#include <stdlib.h>

#ifdef __wasm_atomics__
#include "streams.h"
#endif

static ssize_t fail(int error) {
  errno = error;
  return -1;
}

static void advance(off_t *explicit_offset, uint64_t *shared, size_t bytes) {
  if (explicit_offset) *explicit_offset += bytes;
  else *shared += bytes;
}

// One bounded transfer per call, as allowed by copy_file_range. Use the same
// positioned I/O as readv and writev, including sparse data and shared mappings.
ssize_t copy_file_range(int in, off_t *source, int out, off_t *dest, size_t count, unsigned flags) {
#ifdef __wasm_atomics__
  JS2_DESCRIPTORS();
#endif
  if (flags || (source && *source < 0) || (dest && *dest < 0)) return fail(EINVAL);
  struct js2_range src, dst;
  int error = js2_range_for(in, false, &src);
  if (!error) error = js2_range_for(out, true, &dst);
  if (error) return fail(error);
  uint64_t from = source ? (uint64_t)*source : *src.position;
  uint64_t to = dest ? (uint64_t)*dest : *dst.position;
  if (!count || from >= src.inode->size) return 0;
  if (count > src.inode->size - from) count = src.inode->size - from;
  if (to > INT64_MAX - count) return fail(EFBIG);
  // Check the whole requested range before shortening this transfer. Two
  // distinct open descriptions or hard links may refer to the same inode.
  if (src.inode == dst.inode && (from < to ? to - from : from - to) < count) return fail(EINVAL);

  enum { CHUNK = 128 * 1024 };
  if (count > CHUNK) count = CHUNK;
  uint8_t *buffer = malloc(count);
  if (!buffer) return fail(ENOMEM);
  __wasi_iovec_t read = {.buf = buffer, .buf_len = count};
  __wasi_size_t copied;
  error = __wasi_fd_pread(in, &read, 1, from, &copied);
  if (!error) {
    __wasi_ciovec_t write = {.buf = buffer, .buf_len = copied};
    error = __wasi_fd_pwrite(out, &write, 1, to, &copied);
  }
  free(buffer);
  if (error) return fail(error);
  advance(source, src.position, copied);
  advance(dest, dst.position, copied);
  return copied;
}
