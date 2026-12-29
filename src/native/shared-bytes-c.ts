// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10122) The memory that the programs of an agent cluster share (`shared-bytes.ts`), as native programs have it: pages
// that other processes can see as well. The module of its functions stands beside the program as LLVM of its own.

/** What the names of that module begin with, for the program and for C. */
export const SHARED_BYTES_PREFIX = "js2_shared_";

/** Wait and notify also operate directly on an imported memory, without the JS shared buffer. */
export const ATOMIC_WAIT_C = String.raw`
#include <limits.h>
#ifdef __linux__
#include <linux/futex.h>
#include <sys/syscall.h>
#elif __has_include(<os/os_sync_wait_on_address.h>)
#include <os/os_sync_wait_on_address.h>
#define OS_SYNC
#endif

#ifdef JS2_THREADS
/* (#10123) How many threads this one has started that still run, and whether one ended since it looked. */
static int children;
static volatile sig_atomic_t child_ended;
static void look_after_children(void);
#endif

/* 0: woken, or for no reason; 1: another value was there; 2: the time is over. A negative time has no end. */
u32 js2_atomic_wait(u32 *at, u32 expected, int64_t timeout) {
#ifdef JS2_THREAD_WAIT
  if (JS2_THREAD_WAIT(at)) return thread_wait(at, expected, timeout);
#endif
#ifdef JS2_THREADS
  /* Only a JS mailbox polls for a child that something ended from outside. */
  if (in_shared_bytes(at)) {
    if (child_ended) look_after_children();
    if (children && (timeout < 0 || timeout > 100000000)) timeout = 100000000;
  }
#endif
  if (__atomic_load_n(at, __ATOMIC_SEQ_CST) != expected) return 1;
#ifdef __linux__
  struct timespec time = {.tv_sec = timeout / 1000000000, .tv_nsec = timeout % 1000000000};
  if (!syscall(SYS_futex, at, FUTEX_WAIT, expected, timeout < 0 ? 0 : &time, 0, 0)) return 0;
  return errno == EAGAIN ? 1 : errno == ETIMEDOUT ? 2 : 0;
#elif defined(OS_SYNC)
  int waiting = timeout < 0
    ? os_sync_wait_on_address(at, expected, 4, OS_SYNC_WAIT_ON_ADDRESS_SHARED)
    : timeout == 0 ? -1
    : os_sync_wait_on_address_with_timeout(at, expected, 4, OS_SYNC_WAIT_ON_ADDRESS_SHARED, OS_CLOCK_MACH_ABSOLUTE_TIME, (u64)timeout);
  return waiting >= 0 ? 0 : timeout == 0 || errno == ETIMEDOUT ? 2 : 0;
#else
  /* A system without such a call looks again each millisecond. */
  struct timespec pause = {.tv_nsec = 1000000};
  for (; timeout < 0 || timeout > 0; timeout = timeout < 0 ? timeout : timeout > 1000000 ? timeout - 1000000 : 0) {
    nanosleep(&pause, 0);
    if (__atomic_load_n(at, __ATOMIC_SEQ_CST) != expected) return 0;
  }
  return 2;
#endif
}
/* Touch the word even for notify(0). Waking alone need not read it and trap beyond the memory. */
u32 js2_atomic_notify(u32 *at, u32 count) {
  (void)__atomic_load_n((volatile u32 *)at, __ATOMIC_RELAXED);
  if (!count) return 0;
#ifdef JS2_THREAD_WAIT
  if (JS2_THREAD_WAIT(at)) return thread_notify(at, count);
#endif
#ifdef __linux__
  long woken = syscall(SYS_futex, at, FUTEX_WAKE, count > INT_MAX ? INT_MAX : (int)count, 0, 0, 0);
  return woken < 0 ? 0 : (u32)woken;
#elif defined(OS_SYNC)
  /* The JS mailbox counts its own waiters. It only needs a signal here. */
  if (count > 1) return os_sync_wake_by_address_all(at, 4, OS_SYNC_WAKE_BY_ADDRESS_SHARED) ? 0 : 1;
  return !os_sync_wake_by_address_any(at, 4, OS_SYNC_WAKE_BY_ADDRESS_SHARED);
#else
  return 0;
#endif
}
`;

export const SHARED_BYTES_C = String.raw`
extern memory *const js2_shared_memories[];
INLINE int in_shared_bytes(const u32 *at) {
  return (uintptr_t)at - (uintptr_t)js2_shared_memories[0]->base < RESERVED;
}
/* The memory has all its pages from the start: only those that are written take room. */
__attribute__((constructor)) static void shared_reserve(void) {
  memory *shared = js2_shared_memories[0];
  shared->pages = 0;
  memory_reserve(shared);
  int flags = MAP_SHARED | MAP_ANON | MAP_FIXED;
#ifdef MAP_NORESERVE
  flags |= MAP_NORESERVE;
#endif
  shared->pages = shared->max;
  if (mmap(shared->base, (size_t)shared->max * PAGE, PROT_READ | PROT_WRITE, flags, -1, 0) == MAP_FAILED)
    trap("the system gives no shared memory");
}
`;
