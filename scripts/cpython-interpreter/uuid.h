// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once

typedef unsigned char uuid_t[16];

void js2_uuid_reset(void);
int js2_uuid_time(uuid_t out);

// CPython calls the void libuuid function directly from its Python
// method. Propagate a failed entropy request before it builds a tuple.
#define uuid_generate_time(out) do { \
  if (js2_uuid_time(out) < 0) return PyErr_SetFromErrno(PyExc_OSError); \
} while (0)
