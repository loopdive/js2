// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#include "paths.h"

#include <locale.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

static __wasi_errno_t check_length(const char *path) {
  if (!*path) return __WASI_ERRNO_NOENT;
  return strnlen(path, PATH_MAX) == PATH_MAX ? __WASI_ERRNO_NAMETOOLONG : 0;
}

/** The compiler exchanges paths as UTF-8 even in a single-byte C locale. */
static __wasi_errno_t check_encoding(const char *path) {
  static locale_t utf8;
  if (!utf8) utf8 = newlocale(LC_CTYPE_MASK, "C.UTF-8", NULL);
  if (!utf8) return __WASI_ERRNO_NOMEM;
  locale_t previous = uselocale(utf8);
  size_t count = mbstowcs(NULL, path, 0);
  uselocale(previous);
  return count == (size_t)-1 ? __WASI_ERRNO_ILSEQ : 0;
}

__wasi_errno_t js2_check_path(const char *path) {
  __wasi_errno_t error = check_length(path);
  return error ? error : check_encoding(path);
}

/** The prefix includes its trailing slash. Implicit folders are represented by their children. */
static __wasi_errno_t searchable(const char *name, uint32_t length) {
  if (!length) return 0;
  uint32_t place = js2_place_of(name, length);
  if (!js2_starts_with(place, name, length)) return __WASI_ERRNO_NOENT;
  const struct file *first = js2_files[place];
  if (first->length == length && !(first->inode->mode & S_IXUSR)) return __WASI_ERRNO_ACCES;
  return 0;
}

/** Substitute a target before interpreting the remaining components, in particular "..".
 * Absolute targets restart at the guest root. Relative targets keep the link's parent. */
static __wasi_errno_t expand(char *pending, const struct inode *link, const char *suffix, uint32_t *parent) {
  size_t rest = strlen(suffix);
  if (link->size + rest >= PATH_MAX) return __WASI_ERRNO_NAMETOOLONG;
  memmove(pending + link->size, suffix, rest + 1);
  memcpy(pending, link->data, link->size);
  if (*pending == '/') *parent = 0;
  return 0;
}

__wasi_errno_t js2_resolve(const char *folder, const char *path, enum lookup lookup, struct path *found) {
  __wasi_errno_t error = check_length(path);
  if (error) return error;
  char pending[sizeof(found->name)];
  uint32_t length = *path == '/' ? 0 : strlen(folder);
  if (length >= PATH_MAX) return __WASI_ERRNO_NAMETOOLONG;
  char *name = memcpy(found->name, folder, length);
  unsigned links = 0;
  bool entering = true;
  while (*path) {
    error = searchable(name, length);
    if (error) return error;
    uint32_t part = strcspn(path, "/");
    const char *rest = path + part;
    found->trailing_slash = !part || *rest == '/';
    if (part == 2 && !memcmp(path, "..", 2)) {
      if (length) length--;
      while (length && name[length - 1] != '/') length--;
    } else if (part && !(part == 1 && *path == '.')) {
      if (length + part >= sizeof(found->name)) return __WASI_ERRNO_NAMETOOLONG;
      memcpy(name + length, path, part);
      // Only /tmp keeps names entirely as bytes. Validate when entering any other tree,
      // including after an absolute symlink or ".." brings us back to the root.
      name[length + part] = '/';
      if ((entering || !length) && !js2_temporary_path(name, length + part + 1)) {
        error = check_encoding(path);
        if (error) return error;
      }
      entering = false;
      struct file *file = js2_find_file(name, length + part);
      // Only a slash followed by another component forces an entry operation through a link.
      bool follow = lookup == FOLLOW || (*rest && (lookup != ENTRY || rest[strspn(rest, "/")]));
      if (file && file->inode->symlink && follow) {
        if (++links > 40) return __WASI_ERRNO_LOOP;
        error = expand(pending, file->inode, rest, &length);
        if (error) return error;
        path = pending;
        continue;
      }
      if (file && *rest) return __WASI_ERRNO_NOTDIR;
      length += part + 1;
    }
    path = rest + (*rest == '/');
  }
  found->is_folder = !length || js2_starts_with(js2_place_of(name, length), name, length);
  found->length = length ? length - 1 : 0;
  found->file = found->is_folder ? NULL : js2_find_file(name, found->length);
  return 0;
}
