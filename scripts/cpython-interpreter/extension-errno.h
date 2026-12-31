// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// WASI libc declares errno as thread-local storage. wasm-ld cannot import
// a TLS offset from the reactor. Use libc's accessor on the calling thread.
#include <errno.h>
#undef errno
#ifdef __cplusplus
extern "C"
#endif
int *__errno_location(void);
#define errno (*__errno_location())
