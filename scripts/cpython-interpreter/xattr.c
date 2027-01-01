// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// All names for an inode share the same private attributes. No host paths or fds.
#include "xattr.h"
#include "files.h"
#include "streams.h"
#include "tree.h"

#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

struct js2_xattr {
  struct js2_xattr *next;
  size_t name_size, value_size;
  char name[]; // including the NUL, followed by the raw value
};

void js2_free_xattrs(struct inode *inode) {
  while (inode->attributes) {
    struct js2_xattr *item = inode->attributes;
    inode->attributes = item->next;
    free(item);
  }
}

struct target {
  const char *path;
  int fd;
  bool follow;
};

static int resolve(struct target target, struct inode **inode) {
  int error = target.path ? js2_metadata_at(AT_FDCWD, target.path, target.follow, inode)
                          : js2_fd_metadata(target.fd, inode);
  if (error) return error;
  // Anonymous pipes and sockets have no directory entry to own the storage.
  return (*inode)->entries ? 0 : ENOTSUP;
}

static int fail(int error) {
  errno = error;
  return -1;
}

static struct js2_xattr **find(struct inode *inode, const char *name) {
  struct js2_xattr **slot = &inode->attributes;
  while (*slot && strcmp((*slot)->name, name)) slot = &(*slot)->next;
  return slot;
}

static size_t names_size(const struct inode *inode) {
  size_t total = 0;
  for (const struct js2_xattr *item = inode->attributes; item; item = item->next) total += item->name_size;
  return total;
}

static int check_access(const struct inode *inode, const char *name, int permission) {
  if (!(inode->mode & permission)) return EACCES;
  if (!*name || strlen(name) > XATTR_NAME_MAX) return ERANGE;
  if (!strncmp(name, "user.", 5) && name[5]) return 0;
  if (!strncmp(name, "trusted.", 8) && name[8]) return 0;
  return ENOTSUP;
}

// With zero capacity both get and list report the exact buffer size.
static ssize_t read_attr(struct target target, const char *name, void *dest, size_t capacity) {
  JS2_DESCRIPTORS();
  struct inode *inode;
  int error = resolve(target, &inode);
  // The packaged library and its implicit folders have no attributes.
  if (error == EROFS) return name ? fail(ENODATA) : 0;
  if (error) return fail(error);
  if (name) {
    error = check_access(inode, name, S_IRUSR);
    if (error) return fail(error);
    const struct js2_xattr *item = *find(inode, name);
    if (!item) return fail(ENODATA);
    if (capacity && capacity < item->value_size) return fail(ERANGE);
    if (capacity && item->value_size) memcpy(dest, item->name + item->name_size, item->value_size);
    return item->value_size;
  }
  size_t total = names_size(inode);
  if (!capacity) return total;
  if (capacity < total) return fail(ERANGE);
  char *out = dest;
  for (const struct js2_xattr *item = inode->attributes; item; item = item->next) {
    memcpy(out, item->name, item->name_size);
    out += item->name_size;
  }
  return total;
}

static int update(struct target target, const char *name, const void *value, size_t size, int flags, bool remove) {
  if (flags != 0 && flags != XATTR_CREATE && flags != XATTR_REPLACE) return fail(EINVAL);
  if (size > XATTR_SIZE_MAX) return fail(E2BIG);
  JS2_DESCRIPTORS();
  struct inode *inode;
  int error = resolve(target, &inode);
  if (!error) error = check_access(inode, name, S_IWUSR);
  if (error) return fail(error);
  struct js2_xattr **slot = find(inode, name);
  struct js2_xattr *old = *slot;
  if (!old && (remove || flags == XATTR_REPLACE)) return fail(ENODATA);
  if (old && flags == XATTR_CREATE) return fail(EEXIST);
  if (remove) {
    *slot = old->next;
  } else {
    size_t length = strlen(name) + 1;
    if (!old && names_size(inode) + length > XATTR_LIST_MAX) return fail(ENOSPC);
    // Allocate before unlinking the previous value so failure is atomic.
    struct js2_xattr *item = malloc(sizeof(*item) + length + size);
    if (!item) return fail(ENOMEM);
    item->next = old ? old->next : NULL;
    item->name_size = length;
    item->value_size = size;
    memcpy(item->name, name, length);
    if (size) memcpy(item->name + length, value, size);
    *slot = item;
  }
  free(old);
  inode->changed = js2_now();
  return 0;
}

ssize_t getxattr(const char *path, const char *name, void *dest, size_t size) {
  return read_attr((struct target){.path = path, .follow = true}, name, dest, size);
}
ssize_t lgetxattr(const char *path, const char *name, void *dest, size_t size) {
  return read_attr((struct target){.path = path}, name, dest, size);
}
ssize_t fgetxattr(int fd, const char *name, void *dest, size_t size) {
  return read_attr((struct target){.fd = fd}, name, dest, size);
}

ssize_t listxattr(const char *path, char *dest, size_t size) {
  return read_attr((struct target){.path = path, .follow = true}, NULL, dest, size);
}
ssize_t llistxattr(const char *path, char *dest, size_t size) {
  return read_attr((struct target){.path = path}, NULL, dest, size);
}
ssize_t flistxattr(int fd, char *dest, size_t size) {
  return read_attr((struct target){.fd = fd}, NULL, dest, size);
}

int setxattr(const char *path, const char *name, const void *value, size_t size, int flags) {
  return update((struct target){.path = path, .follow = true}, name, value, size, flags, false);
}
int lsetxattr(const char *path, const char *name, const void *value, size_t size, int flags) {
  return update((struct target){.path = path}, name, value, size, flags, false);
}
int fsetxattr(int fd, const char *name, const void *value, size_t size, int flags) {
  return update((struct target){.fd = fd}, name, value, size, flags, false);
}

int removexattr(const char *path, const char *name) {
  return update((struct target){.path = path, .follow = true}, name, NULL, 0, 0, true);
}
int lremovexattr(const char *path, const char *name) {
  return update((struct target){.path = path}, name, NULL, 0, 0, true);
}
int fremovexattr(int fd, const char *name) {
  return update((struct target){.fd = fd}, name, NULL, 0, 0, true);
}
