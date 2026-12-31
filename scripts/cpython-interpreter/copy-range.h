// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include <sys/types.h>

#ifdef __cplusplus
extern "C"
#endif
ssize_t copy_file_range(int in, off_t *source, int out, off_t *dest, size_t count, unsigned flags);
