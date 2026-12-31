// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The WASI build of SQLite defaults to a single lock directory, which prevents a second connection from reading
// during a transaction. The Unix VFS already coordinates connections in one process by device and inode.
#define SQLITE_DEFAULT_UNIX_VFS "unix"
#define SQLITE_EXTRA_INIT js2_sqlite_init
#define SQLITE_OMIT_WAL
#define SQLITE_MAX_MMAP_SIZE 0
#define SQLITE_TEMP_STORE 3
#define SQLITE_ENABLE_FTS4
#define SQLITE_ENABLE_FTS5
#define SQLITE_ENABLE_RTREE
#define SQLITE_ENABLE_MATH_FUNCTIONS
#include "sqlite3.c"

/** POSIX record locks conflict only with locks in other processes. No other process can access this guest's
 * files. Keep SQLite's own per-inode locking intact, and handle only its operating system calls here.
 * The WASI values of F_GETLK and F_SETLK come from the amalgamation above. */
static int guest_fcntl(int fd, int operation, ...) {
  va_list args;
  va_start(args, operation);
  int result;
  if (operation == F_GETLK || operation == F_SETLK || operation == F_SETLKW) {
    struct stat status;
    result = fstat(fd, &status);
    if (!result && operation == F_GETLK) va_arg(args, struct flock *)->l_type = F_UNLCK;
  } else if (operation == F_GETFD || operation == F_SETFD) {
    result = fcntl(fd, operation, va_arg(args, int));
  } else {
    errno = EINVAL;
    result = -1;
  }
  va_end(args);
  return result;
}

int js2_sqlite_init(const char *unused) {
  sqlite3_vfs *vfs = sqlite3_vfs_find("unix");
  if (!vfs || vfs->iVersion < 3 || !vfs->xSetSystemCall) return SQLITE_ERROR;
  return vfs->xSetSystemCall(vfs, "fcntl", (sqlite3_syscall_ptr)guest_fcntl);
}
