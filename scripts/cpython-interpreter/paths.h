// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include "tree.h"
#include <limits.h>
#include <wasi/api.h>

struct path {
  char name[PATH_MAX]; // without slashes around it, and empty for the root
  uint32_t length;
  struct file *file;
  bool is_folder, trailing_slash;
};

/** Whether the operation follows the last link. A slash after the name requests a directory,
 * but an operation on the entry itself (e.g. unlink) must never remove a link's target. */
enum lookup { ENTRY, NOFOLLOW, FOLLOW };

bool js2_temporary_path(const char *name, uint32_t length);
__wasi_errno_t js2_resolve(const char *folder, const char *path, enum lookup lookup, struct path *found);
__wasi_errno_t js2_check_path(const char *path);
