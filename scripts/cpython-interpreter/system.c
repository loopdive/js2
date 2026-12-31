// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The guest polls its own descriptors. Time and random bits come from the host.
#include "files.h"

#include <errno.h>
#include <pthread.h>
#include <string.h>
#include <sys/select.h>
#include <wasi/api.h>

#include "rust-calls.h"
#include "streams.h"

__attribute__((import_module("env"), import_name("__date_now"))) double date_now(void);
__attribute__((import_module("env"), import_name("__monotonic_now"))) double monotonic_now(void);
__attribute__((import_module("env"), import_name("__random_bits"))) double random_bits(void);

static __wasi_timestamp_t read_clock(__wasi_clockid_t clock) {
  return (__wasi_timestamp_t)((clock == __WASI_CLOCKID_REALTIME ? date_now() : monotonic_now()) * 1e6);
}

uint64_t js2_now(void) { return read_clock(__WASI_CLOCKID_REALTIME); }

__wasi_errno_t __wasi_clock_time_get(__wasi_clockid_t clock, __wasi_timestamp_t precision, __wasi_timestamp_t *time) {
  *time = read_clock(clock);
  return 0;
}

__wasi_errno_t __wasi_clock_res_get(__wasi_clockid_t clock, __wasi_timestamp_t *resolution) {
  *resolution = 1000000;
  return 0;
}

__wasi_errno_t __wasi_random_get(uint8_t *buffer, __wasi_size_t size) {
  while (size) {
    // The host returns NaN when it cannot supply entropy. Never cast it to a word.
    double value = random_bits();
    if (!(value >= 0 && value <= UINT32_MAX) || value != (uint32_t)value) return __WASI_ERRNO_IO;
    uint32_t bits = (uint32_t)value;
    size_t count = size < sizeof(bits) ? size : sizeof(bits);
    memcpy(buffer, &bits, count);
    buffer += count;
    size -= count;
  }
  return 0;
}

// poll needs a per-descriptor POLLNVAL. wasi-libc drops that event when
// converting back to fd_sets, so pselect needs EBADF on the call itself.
static _Thread_local bool selecting;

// The guest has no out-of-band transport. An exception set still names
// descriptors to validate, but ordinary readiness belongs only to read/write.
// wasi-libc otherwise rejects even a valid set with ENOSYS.
int __real_pselect(int, fd_set *, fd_set *, fd_set *, const struct timespec *, const sigset_t *);
__attribute__((export_name("pselect")))
int __wrap_pselect(int n, fd_set *read, fd_set *write, fd_set *except, const struct timespec *timeout,
                   const sigset_t *mask) {
  JS2_DESCRIPTORS();
  for (size_t i = 0; except && i < except->__nfds; ++i) {
    int fd = except->__fds[i];
    __wasi_fdstat_t stat;
    if (fd < n && __wasi_fd_fdstat_get(fd, &stat)) {
      errno = EBADF;
      return -1;
    }
  }
  selecting = true;
  int result = __real_pselect(n, read, write, NULL, timeout, mask);
  selecting = false;
  if (result >= 0 && except) FD_ZERO(except);
  return result;
}

// Relative subscriptions share a fixed origin across wakeups, even when
// unrelated pipes are active. Absolute deadlines use their requested clock.
static uint64_t remaining(const __wasi_subscription_clock_t *timer, uint64_t start, uint64_t now) {
  uint64_t elapsed = timer->flags & __WASI_SUBCLOCKFLAGS_SUBSCRIPTION_CLOCK_ABSTIME
                         ? read_clock(timer->id)
                         : now - start;
  return elapsed >= timer->timeout ? 0 : timer->timeout - elapsed;
}

__wasi_errno_t __wasi_poll_oneoff(const __wasi_subscription_t *in, __wasi_event_t *out, __wasi_size_t count,
                                  __wasi_size_t *events) {
  if (!count) return __WASI_ERRNO_INVAL;
  uint64_t start = read_clock(__WASI_CLOCKID_MONOTONIC), now = start;
  JS2_DESCRIPTORS();
  uint64_t version = js2_stream_version();
  for (;;) {
    uint64_t delay = UINT64_MAX;
    *events = 0;
    for (size_t i = 0; i < count; i++) {
      if (in[i].u.tag == __WASI_EVENTTYPE_CLOCK) {
        uint64_t left = remaining(&in[i].u.u.clock, start, now);
        if (!left) out[(*events)++] = (__wasi_event_t){.userdata = in[i].userdata, .type = __WASI_EVENTTYPE_CLOCK};
        if (left < delay) delay = left;
      } else if (in[i].u.tag == __WASI_EVENTTYPE_FD_READ || in[i].u.tag == __WASI_EVENTTYPE_FD_WRITE) {
        if (js2_stream_event(&in[i], &out[*events], version)) {
          if (selecting && out[*events].error == __WASI_ERRNO_BADF) return __WASI_ERRNO_BADF;
          (*events)++;
        }
      } else return __WASI_ERRNO_INVAL;
    }
    if (*events) return 0;
#ifdef __wasm_atomics__
    js2_wait_change(delay);
#else
    if (delay == UINT64_MAX) return __WASI_ERRNO_DEADLK;
    while (read_clock(__WASI_CLOCKID_MONOTONIC) - now < delay) {}
#endif
    now = read_clock(__WASI_CLOCKID_MONOTONIC);
  }
}

// What does not exist here

_Noreturn void __wasi_proc_exit(__wasi_exitcode_t code) { __builtin_trap(); }
__wasi_errno_t __wasi_sched_yield(void) { return 0; }
__wasi_errno_t __wasi_args_sizes_get(__wasi_size_t *count, __wasi_size_t *size) { return *count = *size = 0; }
__wasi_errno_t __wasi_args_get(uint8_t **values, uint8_t *buffer) { return 0; }
__wasi_errno_t __wasi_environ_sizes_get(__wasi_size_t *count, __wasi_size_t *size) { return *count = *size = 0; }
__wasi_errno_t __wasi_environ_get(uint8_t **values, uint8_t *buffer) { return 0; }

static __wasi_errno_t file_operation(__wasi_fd_t fd, __wasi_errno_t stream, __wasi_errno_t file) {
  JS2_DESCRIPTORS();
  __wasi_fdstat_t stat;
  __wasi_errno_t error = __wasi_fd_fdstat_get(fd, &stat);
  if (error) return error;
  return js2_is_stream(fd) ? stream : file;
}

__wasi_errno_t __wasi_fd_advise(__wasi_fd_t fd, __wasi_filesize_t offset, __wasi_filesize_t size, __wasi_advice_t a) {
  return file_operation(fd, __WASI_ERRNO_SPIPE, 0);
}
__wasi_errno_t __wasi_fd_datasync(__wasi_fd_t fd) { return file_operation(fd, __WASI_ERRNO_INVAL, 0); }
__wasi_errno_t __wasi_fd_sync(__wasi_fd_t fd) { return __wasi_fd_datasync(fd); }
__wasi_errno_t __wasi_fd_allocate(__wasi_fd_t fd, __wasi_filesize_t offset, __wasi_filesize_t size) {
  return file_operation(fd, __WASI_ERRNO_SPIPE, __WASI_ERRNO_ROFS);
}

#define REFUSED(name, error, ...) \
  __wasi_errno_t name(__VA_ARGS__) { return error; }
REFUSED(__wasi_fd_fdstat_set_rights, __WASI_ERRNO_NOTSUP, __wasi_fd_t f, __wasi_rights_t b, __wasi_rights_t i)

#ifndef __wasm_atomics__
// The unthreaded SDK reports EAGAIN, which makes some libraries retry forever.
int pthread_create(pthread_t *thread, const pthread_attr_t *settings, void *(*start)(void *), void *argument) {
  return ENOSYS;
}
#endif

DIRECT(args_get) DIRECT(args_sizes_get) DIRECT(clock_res_get) DIRECT(clock_time_get) DIRECT(environ_get)
DIRECT(environ_sizes_get) DIRECT(fd_advise) DIRECT(fd_allocate) DIRECT(fd_datasync) DIRECT(fd_fdstat_set_rights)
DIRECT(fd_sync) DIRECT(poll_oneoff) DIRECT(proc_exit) DIRECT(random_get) DIRECT(sched_yield)
