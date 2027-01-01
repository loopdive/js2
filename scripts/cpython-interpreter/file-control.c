// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#include "file-control.h"

#include <string.h>
#include <unistd.h>

#include "streams.h"
#include "tree.h"

// Called under the descriptor lock with the open description pinned.
// Count readers, or -1 for a writer. Conversions drop the old lock first:
// two readers upgrading must not wait on one another indefinitely.
int js2_change_lock(struct inode *inode, uint8_t *held, int operation) {
  const int want = operation & ~LOCK_NB;
  if (want != LOCK_UN && want != LOCK_SH && want != LOCK_EX) return js2_control_error(EINVAL);
  for (;;) {
    if (*held == want) return 0;
    if (*held) {
      inode->holders -= *held == LOCK_SH ? 1 : -1;
      *held = 0;
      js2_stream_changed();
    }
    if (want == LOCK_UN) return 0;
    if (!inode->holders || (inode->holders > 0 && want == LOCK_SH)) {
      inode->holders += want == LOCK_SH ? 1 : -1;
      *held = want;
      return 0;
    }
    int error = js2_wait_stream(operation & LOCK_NB ? O_NONBLOCK : 0);
    if (error) return js2_control_error(error);
  }
}

// POSIX record locks have a process owner, unlike BSD flock. The private
// filesystem has exactly one process, even with multiple interpreters.
// Its own locks never conflict. Validate the entire request before granting.
int js2_record_lock(int fd, int code, struct flock *record) {
  JS2_DESCRIPTORS();
  __wasi_fdstat_t stat;
  int error = __wasi_fd_fdstat_get(fd, &stat);
  if (error) return js2_control_error(error);
  if (stat.fs_filetype != __WASI_FILETYPE_REGULAR_FILE) return js2_control_error(EINVAL);
  int type = record->l_type;
  if (type != F_WRLCK && type != F_RDLCK && (type != F_UNLCK || code == F_GETLK))
    return js2_control_error(EINVAL);
  if (code != F_GETLK && ((type == F_WRLCK && !(stat.fs_rights_base & __WASI_RIGHTS_FD_WRITE)) ||
                          (type == F_RDLCK && !(stat.fs_rights_base & __WASI_RIGHTS_FD_READ))))
    return js2_control_error(EBADF);

  uint64_t base = 0;
  if (record->l_whence == SEEK_CUR) {
    error = __wasi_fd_tell(fd, &base);
  } else if (record->l_whence == SEEK_END) {
    __wasi_filestat_t file;
    error = __wasi_fd_filestat_get(fd, &file);
    if (!error) base = file.size;
  } else if (record->l_whence != SEEK_SET) return js2_control_error(EINVAL);
  if (error) return js2_control_error(error);
  int64_t start, last;
  int64_t delta = record->l_len > 0 ? record->l_len - 1 : record->l_len;
  if (__builtin_add_overflow(base, record->l_start, &start) || __builtin_add_overflow(start, delta, &last))
    return js2_control_error(EOVERFLOW);
  if (start < 0 || last < 0) return js2_control_error(EINVAL);
  if (code == F_GETLK) record->l_type = F_UNLCK;
  return 0;
}

int js2_control_buffer(int fd, int code, void *data, size_t size) {
  if (code != F_GETLK && code != F_SETLK && code != F_SETLKW) {
    if (code == F_GETFD || code == F_GETFL || code == F_GETPIPE_SZ) return js2_control_int(fd, code, 0);
    return js2_control_error(js2_control_int(fd, F_GETFD, 0) < 0 ? EBADF : EINVAL);
  }
  // Accept both the ILP32 long-based layout and the SDK's 64-bit off_t.
  // Never read trailing ABI padding or assume alignment of Python buffers.
  struct narrow_lock { int16_t type, whence; int32_t start, length, pid; };
  struct flock record = {0};
  if (size == sizeof(struct narrow_lock)) {
    struct narrow_lock narrow;
    memcpy(&narrow, data, sizeof(narrow));
    record.l_type = narrow.type;
    record.l_whence = narrow.whence;
    record.l_start = narrow.start;
    record.l_len = narrow.length;
  } else {
    const size_t fields = offsetof(struct flock, l_pid) + sizeof(record.l_pid);
    if (size < fields) return js2_control_error(EINVAL);
    memcpy(&record, data, fields);
  }
  int result = js2_record_lock(fd, code, &record);
  if (!result && code == F_GETLK) memcpy(data, &record.l_type, sizeof(record.l_type));
  return result;
}
