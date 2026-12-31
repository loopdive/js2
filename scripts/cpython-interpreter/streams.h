// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <wasi/api.h>

enum { MOST_OPEN = 256 };

#ifdef __wasm_atomics__
// libc sometimes reenters WASI (e.g. read on a socket). Only the outer call
// acquires the lock. A blocking call can always release it in one step.
bool js2_enter_descriptors(void);
void js2_leave_descriptors(bool *owner);
#define JS2_DESCRIPTORS() bool lock_owner __attribute__((cleanup(js2_leave_descriptors))) = js2_enter_descriptors()

// An active transfer owns the original open description until it returns,
// even if close or dup2 removes the descriptor while its thread sleeps.
struct open;
struct open *js2_hold_open(int fd);
void js2_drop_open(struct open **active);
#define JS2_HOLD_OPEN(fd) struct open *active __attribute__((cleanup(js2_drop_open))) = js2_hold_open(fd)

void js2_stream_changed(void);
void js2_wait_change(uint64_t nanoseconds);
uint64_t js2_stream_version(void);
void js2_retire_fd(int fd);
bool js2_replaced(int fd, uint64_t since);
#else
#define JS2_DESCRIPTORS() ((void)0)
#define JS2_HOLD_OPEN(fd) ((void)0)
static inline void js2_stream_changed(void) {}
static inline uint64_t js2_stream_version(void) { return 0; }
static inline void js2_retire_fd(int fd) {}
static inline bool js2_replaced(int fd, uint64_t since) { return false; }
#endif

// Called with the lock held. Check the endpoint again after each wake.
static inline __wasi_errno_t js2_wait_stream(__wasi_fdflags_t flags) {
  if (flags & __WASI_FDFLAGS_NONBLOCK) return __WASI_ERRNO_AGAIN;
#ifdef __wasm_atomics__
  js2_wait_change(UINT64_MAX);
  return 0;
#else
  return __WASI_ERRNO_DEADLK;
#endif
}

// An accept or datagram receive instead observes close of the descriptor.
static inline __wasi_errno_t js2_wait_fd(int fd, __wasi_fdflags_t flags) {
  uint64_t version = js2_stream_version();
  __wasi_errno_t error = js2_wait_stream(flags);
  return js2_replaced(fd, version) ? __WASI_ERRNO_BADF : error;
}
