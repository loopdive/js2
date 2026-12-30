// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// One guest owns the descriptors, the port namespace and all the buffers.
#include "streams.h"

#ifdef __wasm_atomics__
#include <pthread.h>

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static _Thread_local bool held;
static unsigned waiters;
static int sequence;
static uint64_t version, retired[MOST_OPEN];

bool js2_enter_descriptors(void) {
  if (held) return false;
  pthread_mutex_lock(&lock);
  held = true;
  return true;
}

void js2_leave_descriptors(bool *owner) {
  if (!*owner) return;
  held = false;
  pthread_mutex_unlock(&lock);
}

// Check and subscribe under the same mutex. A change between unlock and
// wait makes the Wasm comparison fail immediately, so no wakeup is lost.
void js2_wait_change(uint64_t nanoseconds) {
  int before = __atomic_load_n(&sequence, __ATOMIC_RELAXED);
  int64_t delay = nanoseconds == UINT64_MAX ? -1 : nanoseconds > INT64_MAX ? INT64_MAX : (int64_t)nanoseconds;
  waiters++;
  pthread_mutex_unlock(&lock);
  __builtin_wasm_memory_atomic_wait32(&sequence, before, delay);
  pthread_mutex_lock(&lock);
  waiters--;
}

void js2_stream_changed(void) {
  if (!waiters) return;
  __atomic_fetch_add(&sequence, 1, __ATOMIC_RELAXED);
  __builtin_wasm_memory_atomic_notify(&sequence, INT32_MAX);
}

// A blocked operation must never resume on a different file which reused
// the number, even if the allocator also recycled its address.
uint64_t js2_stream_version(void) { return version; }

void js2_retire_fd(int fd) {
  retired[fd] = ++version;
  js2_stream_changed();
}

bool js2_replaced(int fd, uint64_t since) {
  return (unsigned)fd < MOST_OPEN && retired[fd] > since;
}
#endif
