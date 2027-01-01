// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// WASI preview 1 has file types but no permission or owner fields.
// Use one translation for stat, lstat, fstatat and fstat.
#include "streams.h"
#include "files.h"
#include "grp.h"
#include "tree.h"

#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <sys/stat.h>
#include <wasi/libc-find-relpath.h>
#include <wasi/libc-nocwd.h>

static mode_t mask = 0022;

__attribute__((export_name("umask"))) mode_t umask(mode_t mode) {
  JS2_DESCRIPTORS();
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

int js2_metadata_at(int fd, const char *path, bool follow, struct inode **inode) {
  char buffer[4096];
  fd = relative_to(fd, &path, buffer);
  return fd < 0 ? errno : js2_path_metadata(fd, path, follow, inode);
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
  JS2_DESCRIPTORS();
  struct inode *inode = NULL;
  int error = js2_metadata_at(fd, path, !(flags & AT_SYMLINK_NOFOLLOW), &inode);
  return set_mode(error, inode, mode);
}

int chmod(const char *path, mode_t mode) { return fchmodat(AT_FDCWD, path, mode, 0); }

int fchmod(int fd, mode_t mode) {
  JS2_DESCRIPTORS();
  struct inode *inode = NULL;
  int error = js2_fd_metadata(fd, &inode);
  return set_mode(error, inode, mode);
}

/** Keep the lookup and open together. WASI drops the creation mode, and
 * O_CREAT on an existing file must preserve its permissions. */
static int open_file(int fd, const char *path, int flags, va_list args) {
  char buffer[4096];
  fd = relative_to(fd, &path, buffer);
  if (fd < 0) return -1;
  JS2_DESCRIPTORS();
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

__attribute__((export_name("mkfifoat"))) int mkfifoat(int fd, const char *path, mode_t mode) {
  JS2_DESCRIPTORS();
  char buffer[4096];
  fd = relative_to(fd, &path, buffer);
  if (fd < 0) return -1;
  int error = js2_make_fifo(fd, path, mode & 07777 & ~mask);
  if (!error) return 0;
  errno = error;
  return -1;
}

__attribute__((export_name("mkfifo"))) int mkfifo(const char *path, mode_t mode) {
  return mkfifoat(AT_FDCWD, path, mode);
}

int mkdirat(int fd, const char *path, mode_t mode) {
  JS2_DESCRIPTORS();
  char buffer[4096];
  fd = relative_to(fd, &path, buffer);
  if (fd < 0 || __wasilibc_nocwd_mkdirat_nomode(fd, path) < 0) return -1;
  return fchmodat(fd, path, mode & ~mask, 0);
}

int mkdir(const char *path, mode_t mode) { return mkdirat(AT_FDCWD, path, mode); }

/** WASI supplies the type for every path. Read-only packages and implicit directories
 * report EROFS to mutation requests but still need readable stat results. */
static void report_metadata(struct stat *info, int error, const struct inode *inode) {
  info->st_gid = error == EROFS ? 0 : getegid();
  mode_t type = info->st_mode & S_IFMT;
  if (!error) info->st_mode = (inode->fifo ? S_IFIFO : type) | inode->mode;
  else if (error == EROFS) {
    if (type == S_IFREG) info->st_mode = type | 0444;
    else if (type == S_IFDIR) info->st_mode = type | 0555;
    else if (type == S_IFCHR) info->st_mode = type | 0666; // /dev/null
  }
}

// wasm-ld also redirects --export to the wrapper. Keep the public libc names for guest extensions.
int __real___wasilibc_nocwd_fstatat(int, const char *, struct stat *, int);
__attribute__((export_name("__wasilibc_nocwd_fstatat")))
int __wrap___wasilibc_nocwd_fstatat(int fd, const char *path, struct stat *info, int flags) {
  JS2_DESCRIPTORS();
  int result = __real___wasilibc_nocwd_fstatat(fd, path, info, flags);
  if (!result) {
    struct inode *inode = NULL;
    int error = js2_path_metadata(fd, path, !(flags & AT_SYMLINK_NOFOLLOW), &inode);
    report_metadata(info, error, inode);
  }
  return result;
}

int __real_fstat(int, struct stat *);
__attribute__((export_name("fstat")))
int __wrap_fstat(int fd, struct stat *info) {
  JS2_DESCRIPTORS();
  int result = __real_fstat(fd, info);
  if (!result) {
    struct inode *inode = NULL;
    int error = js2_fd_metadata(fd, &inode);
    if (info->st_dev == JS2_PIPE_DEVICE) info->st_mode = S_IFIFO;
    report_metadata(info, error, inode);
  }
  return result;
}
