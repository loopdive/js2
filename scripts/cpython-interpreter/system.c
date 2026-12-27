// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The rest of WASI: the time and random bits come from the host of the program. All else answers as a system that does not
// allow it.
#include "files.h"

#include <errno.h>
#include <pthread.h>
#include <string.h>
#include <wasi/api.h>

#include "rust-calls.h"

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
  for (__wasi_size_t i = 0; i < size; i += 4) {
    uint32_t bits = (uint32_t)random_bits();
    memcpy(buffer + i, &bits, size - i < 4 ? size - i : 4);
  }
  return 0;
}

/** Waits for a time only, by asking for it: no host function here can wait. */
__wasi_errno_t __wasi_poll_oneoff(const __wasi_subscription_t *in, __wasi_event_t *out, __wasi_size_t count,
                                  __wasi_size_t *events) {
  const __wasi_subscription_clock_t *clock = NULL;
  for (__wasi_size_t i = 0; i < count && !clock; i++)
    if (in[i].u.tag == __WASI_EVENTTYPE_CLOCK) clock = &in[i].u.u.clock;
  if (!clock) return __WASI_ERRNO_NOTSUP;
  int absolute = clock->flags & __WASI_SUBCLOCKFLAGS_SUBSCRIPTION_CLOCK_ABSTIME;
  __wasi_timestamp_t end = clock->timeout + (absolute ? 0 : read_clock(clock->id));
  while (read_clock(clock->id) < end);
  *out = (__wasi_event_t){.userdata = in[0].userdata, .type = __WASI_EVENTTYPE_CLOCK};
  *events = 1;
  return 0;
}

// What does not exist here

_Noreturn void __wasi_proc_exit(__wasi_exitcode_t code) { __builtin_trap(); }
__wasi_errno_t __wasi_sched_yield(void) { return 0; }
__wasi_errno_t __wasi_args_sizes_get(__wasi_size_t *count, __wasi_size_t *size) { return *count = *size = 0; }
__wasi_errno_t __wasi_args_get(uint8_t **values, uint8_t *buffer) { return 0; }
__wasi_errno_t __wasi_environ_sizes_get(__wasi_size_t *count, __wasi_size_t *size) { return *count = *size = 0; }
__wasi_errno_t __wasi_environ_get(uint8_t **values, uint8_t *buffer) { return 0; }
__wasi_errno_t __wasi_fd_advise(__wasi_fd_t fd, __wasi_filesize_t offset, __wasi_filesize_t size, __wasi_advice_t a) {
  return 0;
}
__wasi_errno_t __wasi_fd_datasync(__wasi_fd_t fd) { return 0; }
__wasi_errno_t __wasi_fd_sync(__wasi_fd_t fd) { return 0; }

#define REFUSED(name, error, ...) \
  __wasi_errno_t name(__VA_ARGS__) { return error; }
REFUSED(__wasi_fd_allocate, __WASI_ERRNO_ROFS, __wasi_fd_t f, __wasi_filesize_t o, __wasi_filesize_t s)
REFUSED(__wasi_fd_fdstat_set_rights, __WASI_ERRNO_NOTSUP, __wasi_fd_t f, __wasi_rights_t b, __wasi_rights_t i)
REFUSED(__wasi_path_link, __WASI_ERRNO_ROFS, __wasi_fd_t f, __wasi_lookupflags_t l, const char *p, __wasi_fd_t n,
        const char *q)
REFUSED(__wasi_path_symlink, __WASI_ERRNO_ROFS, const char *p, __wasi_fd_t f, const char *q)
REFUSED(__wasi_sock_accept, __WASI_ERRNO_NOTSUP, __wasi_fd_t f, __wasi_fdflags_t g, __wasi_fd_t *r)
REFUSED(__wasi_sock_recv, __WASI_ERRNO_NOTSUP, __wasi_fd_t f, const __wasi_iovec_t *i, size_t n, __wasi_riflags_t g,
        __wasi_size_t *s, __wasi_roflags_t *r)
REFUSED(__wasi_sock_send, __WASI_ERRNO_NOTSUP, __wasi_fd_t f, const __wasi_ciovec_t *i, size_t n, __wasi_siflags_t g,
        __wasi_size_t *s)
REFUSED(__wasi_sock_shutdown, __WASI_ERRNO_NOTSUP, __wasi_fd_t f, __wasi_sdflags_t h)

/** The C library's says EAGAIN, as if there were threads at another time. Libraries work without them where there are none. */
int pthread_create(pthread_t *thread, const pthread_attr_t *settings, void *(*start)(void *), void *argument) {
  return ENOSYS;
}

DIRECT(args_get) DIRECT(args_sizes_get) DIRECT(clock_res_get) DIRECT(clock_time_get) DIRECT(environ_get)
DIRECT(environ_sizes_get) DIRECT(fd_advise) DIRECT(fd_allocate) DIRECT(fd_datasync) DIRECT(fd_fdstat_set_rights)
DIRECT(fd_sync) DIRECT(poll_oneoff) DIRECT(proc_exit) DIRECT(random_get) DIRECT(sched_yield)
DIRECT(sock_accept) DIRECT(sock_recv) DIRECT(sock_send) DIRECT(sock_shutdown)
