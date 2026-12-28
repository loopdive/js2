// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// WASI preview 1 has file types but no permission bits. Keep those on the guest inode and let
// wasi-libc translate all other fields. stat, lstat and fstatat share the same underlying call.
#include "files.h"
#include "tree.h"

#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <sys/stat.h>
#include <wasi/libc-find-relpath.h>
#include <wasi/libc-nocwd.h>

static mode_t mask = 0022;

__attribute__((export_name("umask"))) mode_t umask(mode_t mode) {
  mode_t old = mask;
  mask = mode & 0777;
  return old;
}

/** Match wasi-libc's path resolution for both the cwd and directory descriptors. */
static int relative_to(int fd, const char **path, char *buffer) {
  if (fd != AT_FDCWD && **path != '/') {
    if (fd < 0) errno = EBADF;
    return fd;
  }
  char *relative = buffer;
  const char *prefix;
  fd = __wasilibc_find_relpath(*path, &prefix, &relative, 4096);
  *path = relative;
  return fd;
}

static int set_mode(int error, struct inode *inode, mode_t mode) {
  if (error) {
    errno = error;
    return -1;
  }
  inode->mode = mode & 07777;
  inode->changed = js2_now();
  return 0;
}

int fchmodat(int fd, const char *path, mode_t mode, int flags) {
  if (flags & ~AT_SYMLINK_NOFOLLOW) {
    errno = EINVAL;
    return -1;
  }
  char buffer[4096];
  fd = relative_to(fd, &path, buffer);
  if (fd < 0) return -1;
  struct inode *inode = NULL;
  int error = js2_path_metadata(fd, path, !(flags & AT_SYMLINK_NOFOLLOW), &inode);
  return set_mode(error, inode, mode);
}

int chmod(const char *path, mode_t mode) { return fchmodat(AT_FDCWD, path, mode, 0); }

int fchmod(int fd, mode_t mode) {
  struct inode *inode = NULL;
  int error = js2_fd_metadata(fd, &inode);
  return set_mode(error, inode, mode);
}

/** WASI drops the creation mode. In this single-threaded guest the name cannot change between
 * the lookup and open. O_CREAT on an existing file must preserve its permissions. */
static int open_file(int fd, const char *path, int flags, va_list args) {
  char buffer[4096];
  fd = relative_to(fd, &path, buffer);
  if (fd < 0) return -1;
  struct inode *inode;
  bool creating = (flags & O_CREAT) && js2_path_metadata(fd, path, true, &inode) == ENOENT;
  int file = __wasilibc_nocwd_openat_nomode(fd, path, flags);
  if (file >= 0 && creating && !js2_fd_metadata(file, &inode)) inode->mode = va_arg(args, mode_t) & 07777 & ~mask;
  return file;
}

int openat(int fd, const char *path, int flags, ...) {
  va_list args;
  va_start(args, flags);
  int file = open_file(fd, path, flags, args);
  va_end(args);
  return file;
}

int open(const char *path, int flags, ...) {
  va_list args;
  va_start(args, flags);
  int file = open_file(AT_FDCWD, path, flags, args);
  va_end(args);
  return file;
}

int mkdirat(int fd, const char *path, mode_t mode) {
  char buffer[4096];
  fd = relative_to(fd, &path, buffer);
  if (fd < 0 || __wasilibc_nocwd_mkdirat_nomode(fd, path) < 0) return -1;
  return fchmodat(fd, path, mode & ~mask, 0);
}

int mkdir(const char *path, mode_t mode) { return mkdirat(AT_FDCWD, path, mode); }

// wasm-ld also redirects --export to the wrapper. Keep the public libc names for guest extensions.
int __real___wasilibc_nocwd_fstatat(int, const char *, struct stat *, int);
__attribute__((export_name("__wasilibc_nocwd_fstatat")))
int __wrap___wasilibc_nocwd_fstatat(int fd, const char *path, struct stat *info, int flags) {
  int result = __real___wasilibc_nocwd_fstatat(fd, path, info, flags);
  struct inode *inode;
  if (!result && !js2_path_metadata(fd, path, !(flags & AT_SYMLINK_NOFOLLOW), &inode))
    info->st_mode = (info->st_mode & S_IFMT) | inode->mode;
  return result;
}

int __real_fstat(int, struct stat *);
__attribute__((export_name("fstat")))
int __wrap_fstat(int fd, struct stat *info) {
  int result = __real_fstat(fd, info);
  struct inode *inode;
  if (!result && !js2_fd_metadata(fd, &inode)) info->st_mode = (info->st_mode & S_IFMT) | inode->mode;
  return result;
}
