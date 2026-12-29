// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10448) Linux futex reports an exact count. On macOS wake-by-address only reports success, even for
// repeated wakes while a waiter is leaving the kernel. Count the waiting threads under the same lock
// as the value check. JS mailboxes shared between processes have their own queue in shared memory.

export const threadWaitC = (sharedBuffers: boolean): string => String.raw`
#ifndef __linux__
#include <pthread.h>
#define JS2_THREAD_WAIT(at) ${sharedBuffers ? "!in_shared_bytes(at)" : "1"}

typedef struct waiter {
  u32 *at;
  pthread_cond_t ready;
  struct waiter *next;
} waiter;
static pthread_mutex_t wait_lock = PTHREAD_MUTEX_INITIALIZER;
static waiter *first_waiter, **after_last = &first_waiter;

static void unlink_waiter(waiter **link) {
  waiter *one = *link;
  *link = one->next;
  if (!*link) after_last = link;
  one->at = NULL;
}

static u32 thread_wait(u32 *at, u32 expected, int64_t timeout) {
  pthread_mutex_lock(&wait_lock);
  int mismatch = __atomic_load_n(at, __ATOMIC_SEQ_CST) != expected;
  if (mismatch || timeout == 0) {
    pthread_mutex_unlock(&wait_lock);
    return mismatch ? 1 : 2;
  }
  waiter self = {at, PTHREAD_COND_INITIALIZER, NULL};
  *after_last = &self;
  after_last = &self.next;
  struct timespec end;
  if (timeout >= 0) {
    clock_gettime(CLOCK_REALTIME, &end);
    end.tv_nsec += timeout % 1000000000;
    end.tv_sec += timeout / 1000000000 + end.tv_nsec / 1000000000;
    end.tv_nsec %= 1000000000;
  }
  while (self.at) {
    int error = timeout < 0 ? pthread_cond_wait(&self.ready, &wait_lock)
                            : pthread_cond_timedwait(&self.ready, &wait_lock, &end);
    if (error == ETIMEDOUT) break;
    if (error) trap("cannot wait on shared memory");
  }
  u32 result = self.at ? 2 : 0;
  if (self.at) {
    waiter **link = &first_waiter;
    while (*link != &self) link = &(*link)->next;
    unlink_waiter(link);
  }
  pthread_mutex_unlock(&wait_lock);
  pthread_cond_destroy(&self.ready);
  return result;
}

static u32 thread_notify(u32 *at, u32 count) {
  pthread_mutex_lock(&wait_lock);
  u32 woken = 0;
  for (waiter **link = &first_waiter; *link && woken < count;) {
    waiter *one = *link;
    if (one->at != at) link = &one->next;
    else {
      unlink_waiter(link);
      pthread_cond_signal(&one->ready);
      woken++;
    }
  }
  pthread_mutex_unlock(&wait_lock);
  return woken;
}
#endif
`;
