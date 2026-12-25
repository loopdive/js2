// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The system calls of `wasi_snapshot_preview1` that a program of js2 uses, over POSIX. A program that imports anything
// else is refused while it is compiled.

import { type NativeModule, NativeUnsupportedError } from "./decode-module.js";
import { C_TYPES } from "./function-to-c.js";

const WASI_FUNCTIONS = new Set([
  "args_get",
  "args_sizes_get",
  "clock_time_get",
  "environ_get",
  "environ_sizes_get",
  "fd_close",
  "fd_read",
  "fd_write",
  "poll_oneoff",
  "proc_exit",
  "random_get",
  "sched_yield",
]);

export function wasiImport(
  { types, memories }: NativeModule,
  { module, name, type }: NativeModule["imports"][number],
  functionName: string,
): string {
  if (module !== "wasi_snapshot_preview1" || !WASI_FUNCTIONS.has(name))
    throw new NativeUnsupportedError(`the import ${module}.${name}`);
  if (!memories.length) throw new NativeUnsupportedError("system calls of a program without a memory");
  const { params, results } = types[type]!;
  const declared = params.map((param, i) => `${C_TYPES[param]} a${i}`).join(", ");
  const passed = ["&memory0", ...params.map((_, i) => `a${i}`)].join(", ");
  const result = results.length ? C_TYPES[results[0]!] : "void";
  return `static ${result} ${functionName}(${declared || "void"}) { ${results.length ? "return " : ""}wasi_${name}(${passed}); }`;
}

export const WASI_RUNTIME_C = String.raw`
/* System calls. Every address comes from the program and is tested. */
#include <poll.h>
#include <sched.h>
#include <sys/uio.h>
static int argument_count;
static char **arguments;
extern char **environ;
enum { WASI_OK = 0, WASI_AGAIN = 6, WASI_BADF = 8, WASI_FAULT = 21, WASI_INTR = 27, WASI_INVAL = 28, WASI_IO = 29, WASI_NOTSUP = 58, WASI_PIPE = 64 };
COLD u32 wasi_error(void) {
  switch (errno) {
    case EAGAIN: return WASI_AGAIN;
    case EBADF: return WASI_BADF;
    case EINTR: return WASI_INTR;
    case EINVAL: return WASI_INVAL;
    case EPIPE: return WASI_PIPE;
    default: return WASI_IO;
  }
}
INLINE u8 *wasi_at(const memory *m, u32 at, u64 length) {
  if ((u64)at + length > (u64)m->pages * PAGE) trap("memory access out of bounds");
  return m->base + at;
}
COLD u32 wasi_strings_sizes(const memory *m, char **list, u32 count, u32 count_at, u32 size_at) {
  u64 size = 0;
  for (u32 i = 0; i < count; i++) size += strlen(list[i]) + 1;
  if (size > UINT32_MAX) return WASI_INVAL;
  store_u32(wasi_at(m, count_at, 4), count);
  store_u32(wasi_at(m, size_at, 4), (u32)size);
  return WASI_OK;
}
COLD u32 wasi_strings(const memory *m, char **list, u32 count, u32 pointers, u32 bytes) {
  for (u32 i = 0; i < count; i++) {
    size_t length = strlen(list[i]) + 1;
    store_u32(wasi_at(m, pointers + 4 * i, 4), bytes);
    memcpy(wasi_at(m, bytes, length), list[i], length);
    bytes += (u32)length;
  }
  return WASI_OK;
}
COLD u32 environment_count(void) { u32 count = 0; while (environ[count]) count++; return count; }
__attribute__((unused)) static u32 wasi_args_sizes_get(const memory *m, u32 count, u32 size) { return wasi_strings_sizes(m, arguments, (u32)argument_count, count, size); }
__attribute__((unused)) static u32 wasi_args_get(const memory *m, u32 pointers, u32 bytes) { return wasi_strings(m, arguments, (u32)argument_count, pointers, bytes); }
__attribute__((unused)) static u32 wasi_environ_sizes_get(const memory *m, u32 count, u32 size) { return wasi_strings_sizes(m, environ, environment_count(), count, size); }
__attribute__((unused)) static u32 wasi_environ_get(const memory *m, u32 pointers, u32 bytes) { return wasi_strings(m, environ, environment_count(), pointers, bytes); }
__attribute__((unused)) static u32 wasi_vector(const memory *m, u32 fd, u32 list, u32 count, u32 done_at, int writes) {
  struct iovec parts[16];
  u32 used = count < 16 ? count : 16;
  for (u32 i = 0; i < used; i++) {
    const u8 *entry = wasi_at(m, list + 8 * i, 8);
    u32 length = load_u32(entry + 4);
    parts[i] = (struct iovec){wasi_at(m, load_u32(entry), length), length};
  }
  ssize_t done = writes ? writev((int)fd, parts, (int)used) : readv((int)fd, parts, (int)used);
  if (done < 0) return wasi_error();
  store_u32(wasi_at(m, done_at, 4), (u32)done);
  return WASI_OK;
}
__attribute__((unused)) static u32 wasi_fd_write(const memory *m, u32 fd, u32 list, u32 count, u32 done) { return wasi_vector(m, fd, list, count, done, 1); }
__attribute__((unused)) static u32 wasi_fd_read(const memory *m, u32 fd, u32 list, u32 count, u32 done) { return wasi_vector(m, fd, list, count, done, 0); }
__attribute__((unused)) static u32 wasi_fd_close(const memory *m, u32 fd) { (void)m; return close((int)fd) ? wasi_error() : WASI_OK; }
COLD int wasi_clock(u32 id, u64 *now) {
  struct timespec time;
  if (id > 1 || clock_gettime(id ? CLOCK_MONOTONIC : CLOCK_REALTIME, &time)) return 0;
  *now = (u64)time.tv_sec * 1000000000u + (u64)time.tv_nsec;
  return 1;
}
__attribute__((unused)) static u32 wasi_clock_time_get(const memory *m, u32 id, u64 precision, u32 at) {
  u64 now;
  (void)precision;
  if (!wasi_clock(id, &now)) return WASI_INVAL;
  store_u64(wasi_at(m, at, 8), now);
  return WASI_OK;
}
__attribute__((unused)) static u32 wasi_random_get(const memory *m, u32 at, u32 length) {
  u8 *to = wasi_at(m, at, length);
  while (length) {
    u32 part = length < 256 ? length : 256;
    if (getentropy(to, part)) return wasi_error();
    to += part;
    length -= part;
  }
  return WASI_OK;
}
__attribute__((unused)) static u32 wasi_sched_yield(const memory *m) { (void)m; sched_yield(); return WASI_OK; }
__attribute__((unused, noreturn)) static void wasi_proc_exit(const memory *m, u32 code) { (void)m; exit((int)code); }
/* Clocks and readable or writable files; one event at least when it returns. */
__attribute__((unused)) static u32 wasi_poll_oneoff(const memory *m, u32 in, u32 out, u32 count, u32 count_at) {
  struct pollfd files[16];
  u64 wait = UINT64_MAX, now;
  if (!count || count > 16) return WASI_INVAL;
  for (u32 i = 0; i < count; i++) {
    const u8 *entry = wasi_at(m, in + 48 * i, 48);
    u8 kind = load_u8(entry + 8);
    files[i] = (struct pollfd){-1, 0, 0};
    if (kind == 0) {
      u64 at = load_u64(entry + 24);
      if (!wasi_clock(load_u32(entry + 16), &now)) return WASI_INVAL;
      if (load_u16(entry + 40) & 1) at = at > now ? at - now : 0;
      if (at < wait) wait = at;
    } else if (kind <= 2) {
      files[i] = (struct pollfd){(int)load_u32(entry + 16), kind == 1 ? POLLIN : POLLOUT, 0};
    } else return WASI_INVAL;
  }
  u64 begin, limit = wait;
  wasi_clock(1, &begin);
  int ready;
  for (;;) {
    /* Rounded up, so that a timer is not early. */
    u64 ms = wait == UINT64_MAX ? 0 : (wait + 999999) / 1000000;
    ready = poll(files, count, limit == UINT64_MAX ? -1 : ms > 1000000000 ? 1000000000 : (int)ms);
    if (ready > 0 || (ready < 0 && errno != EINTR)) break;
    if (limit == UINT64_MAX) continue;
    wasi_clock(1, &now);
    if (now - begin >= limit) break;
    wait = limit - (now - begin);
  }
  if (ready < 0 && errno != EINTR) return wasi_error();
  u32 events = 0;
  for (u32 i = 0; i < count; i++) {
    const u8 *entry = wasi_at(m, in + 48 * i, 48);
    u8 kind = load_u8(entry + 8);
    if (kind == 0) {
      if (ready > 0) continue;
      u64 at = load_u64(entry + 24);
      if (load_u16(entry + 40) & 1) { wasi_clock(load_u32(entry + 16), &now); at = 0; (void)now; }
      if (!(load_u16(entry + 40) & 1) && at != limit) continue;
    } else if (!files[i].revents) continue;
    u8 *event = wasi_at(m, out + 32 * events++, 32);
    memset(event, 0, 32);
    store_u64(event, load_u64(entry));
    store_u16(event + 8, files[i].revents & POLLNVAL ? WASI_BADF : WASI_OK);
    store_u8(event + 10, kind);
    if (kind) { store_u64(event + 16, 1); store_u16(event + 24, files[i].revents & POLLHUP ? 1 : 0); }
  }
  store_u32(wasi_at(m, count_at, 4), events);
  return WASI_OK;
}
`;
