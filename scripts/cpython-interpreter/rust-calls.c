// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// WASI for libraries that call it without the C library, as Rust's do. Their paths have a length and no zero at the end.
#include "rust-calls.h"

#include <string.h>
#include <wasi/api.h>

/** `path` with a zero at its end. What is too long stays too long for `find` in files.c. */
static const char *ended(char buffer[4096], const char *path, size_t length) {
  if (length >= 4096) length = 4095;
  memcpy(buffer, path, length);
  buffer[length] = 0;
  return buffer;
}
#define ENDED(path) ended((char[4096]){0}, path, path##_length)

__wasi_errno_t direct_path_open(__wasi_fd_t fd, __wasi_lookupflags_t lookup, const char *path, size_t path_length,
                                __wasi_oflags_t how, __wasi_rights_t rights, __wasi_rights_t inherited,
                                __wasi_fdflags_t flags, __wasi_fd_t *result) NAMED(path_open);
__wasi_errno_t direct_path_open(__wasi_fd_t fd, __wasi_lookupflags_t lookup, const char *path, size_t path_length,
                                __wasi_oflags_t how, __wasi_rights_t rights, __wasi_rights_t inherited,
                                __wasi_fdflags_t flags, __wasi_fd_t *result) {
  return __wasi_path_open(fd, lookup, ENDED(path), how, rights, inherited, flags, result);
}
__wasi_errno_t direct_path_filestat_get(__wasi_fd_t fd, __wasi_lookupflags_t flags, const char *path,
                                        size_t path_length, __wasi_filestat_t *stat) NAMED(path_filestat_get);
__wasi_errno_t direct_path_filestat_get(__wasi_fd_t fd, __wasi_lookupflags_t flags, const char *path,
                                        size_t path_length, __wasi_filestat_t *stat) {
  return __wasi_path_filestat_get(fd, flags, ENDED(path), stat);
}
__wasi_errno_t direct_path_readlink(__wasi_fd_t fd, const char *path, size_t path_length, uint8_t *buffer,
                                    __wasi_size_t size, __wasi_size_t *used) NAMED(path_readlink);
__wasi_errno_t direct_path_readlink(__wasi_fd_t fd, const char *path, size_t path_length, uint8_t *buffer,
                                    __wasi_size_t size, __wasi_size_t *used) {
  return __wasi_path_readlink(fd, ENDED(path), buffer, size, used);
}

__wasi_errno_t direct_path_create_directory(__wasi_fd_t fd, const char *path, size_t path_length) NAMED(path_create_directory);
__wasi_errno_t direct_path_create_directory(__wasi_fd_t fd, const char *path, size_t path_length) {
  return __wasi_path_create_directory(fd, ENDED(path));
}
__wasi_errno_t direct_path_remove_directory(__wasi_fd_t fd, const char *path, size_t path_length) NAMED(path_remove_directory);
__wasi_errno_t direct_path_remove_directory(__wasi_fd_t fd, const char *path, size_t path_length) {
  return __wasi_path_remove_directory(fd, ENDED(path));
}
__wasi_errno_t direct_path_unlink_file(__wasi_fd_t fd, const char *path, size_t path_length) NAMED(path_unlink_file);
__wasi_errno_t direct_path_unlink_file(__wasi_fd_t fd, const char *path, size_t path_length) {
  return __wasi_path_unlink_file(fd, ENDED(path));
}
__wasi_errno_t direct_path_filestat_set_times(__wasi_fd_t fd, __wasi_lookupflags_t lookup, const char *path, size_t path_length,
                                               __wasi_timestamp_t read, __wasi_timestamp_t changed, __wasi_fstflags_t flags) NAMED(path_filestat_set_times);
__wasi_errno_t direct_path_filestat_set_times(__wasi_fd_t fd, __wasi_lookupflags_t lookup, const char *path, size_t path_length,
                                               __wasi_timestamp_t read, __wasi_timestamp_t changed, __wasi_fstflags_t flags) {
  return __wasi_path_filestat_set_times(fd, lookup, ENDED(path), read, changed, flags);
}
__wasi_errno_t direct_path_rename(__wasi_fd_t fd, const char *path, size_t path_length, __wasi_fd_t new_fd, const char *to,
                                  size_t to_length) NAMED(path_rename);
__wasi_errno_t direct_path_rename(__wasi_fd_t fd, const char *path, size_t path_length, __wasi_fd_t new_fd, const char *to,
                                  size_t to_length) {
  return __wasi_path_rename(fd, ENDED(path), new_fd, ENDED(to));
}
__wasi_errno_t direct_path_link(__wasi_fd_t fd, __wasi_lookupflags_t lookup, const char *path, size_t path_length,
                                __wasi_fd_t new_fd, const char *to, size_t to_length) NAMED(path_link);
__wasi_errno_t direct_path_link(__wasi_fd_t fd, __wasi_lookupflags_t lookup, const char *path, size_t path_length,
                                __wasi_fd_t new_fd, const char *to, size_t to_length) {
  return __wasi_path_link(fd, lookup, ENDED(path), new_fd, ENDED(to));
}
__wasi_errno_t direct_path_symlink(const char *path, size_t path_length, __wasi_fd_t fd, const char *to, size_t to_length) NAMED(path_symlink);
__wasi_errno_t direct_path_symlink(const char *path, size_t path_length, __wasi_fd_t fd, const char *to, size_t to_length) {
  return __wasi_path_symlink(ENDED(path), fd, ENDED(to));
}

/** No longer in the C library's headers. */
__wasi_errno_t direct_proc_raise(int signal) NAMED(proc_raise);
__wasi_errno_t direct_proc_raise(int signal) { return __WASI_ERRNO_NOTSUP; }
