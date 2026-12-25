// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The system calls of `wasi_snapshot_preview1` that a program of js2 uses, over POSIX. A program that imports anything
// else is refused while it is compiled.

export const WASI_FUNCTIONS = new Set([
  "args_get",
  "args_sizes_get",
  "clock_time_get",
  "environ_get",
  "environ_sizes_get",
  "fd_close",
  "fd_prestat_dir_name",
  "fd_prestat_get",
  "fd_read",
  "fd_write",
  "path_filestat_get",
  "path_open",
  "poll_oneoff",
  "proc_exit",
  "random_get",
  "sched_yield",
]);

export const WASI_RUNTIME_C = String.raw`
/* System calls. Every address comes from the program and is tested. */
#include <poll.h>
#include <sched.h>
#include <sys/uio.h>
extern char **environ;
enum { WASI_OK = 0, WASI_BADF = 8, WASI_INVAL = 28, WASI_IO = 29, WASI_NAMETOOLONG = 37 };
/* The number that WASI gives an error of the system. */
#define ERRORS(E) E(EACCES, 2) E(EAGAIN, 6) E(EBADF, WASI_BADF) E(EEXIST, 20) E(EFBIG, 22) E(EINTR, 27)       \
  E(EINVAL, WASI_INVAL) E(EISDIR, 31) E(ELOOP, 32) E(EMFILE, 33) E(ENAMETOOLONG, WASI_NAMETOOLONG)          \
  E(ENFILE, 41) E(ENOENT, 44) E(ENOMEM, 48) E(ENOSPC, 51) E(ENOTDIR, 54) E(EPERM, 63) E(EPIPE, 64) E(EROFS, 69)
COLD u32 wasi_error(void) {
#define CASE(SYSTEM, WASI) case SYSTEM: return WASI;
  switch (errno) { ERRORS(CASE) default: return WASI_IO; }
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
u32 js2_args_sizes_get(const memory *m, u32 count, u32 size) { return wasi_strings_sizes(m, arguments, (u32)argument_count, count, size); }
u32 js2_args_get(const memory *m, u32 pointers, u32 bytes) { return wasi_strings(m, arguments, (u32)argument_count, pointers, bytes); }
u32 js2_environ_sizes_get(const memory *m, u32 count, u32 size) { return wasi_strings_sizes(m, environ, environment_count(), count, size); }
u32 js2_environ_get(const memory *m, u32 pointers, u32 bytes) { return wasi_strings(m, environ, environment_count(), pointers, bytes); }
static u32 wasi_vector(const memory *m, u32 fd, u32 list, u32 count, u32 done_at, int writes) {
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
u32 js2_fd_write(const memory *m, u32 fd, u32 list, u32 count, u32 done) { return wasi_vector(m, fd, list, count, done, 1); }
u32 js2_fd_read(const memory *m, u32 fd, u32 list, u32 count, u32 done) { return wasi_vector(m, fd, list, count, done, 0); }
u32 js2_fd_close(const memory *m, u32 fd) { (void)m; return close((int)fd) ? wasi_error() : WASI_OK; }
/*
 * Files. A program may open what its user may: the granted directories are the root, 3, and the current one, 4. They
 * are numbers only and take no descriptor.
 */
enum { ROOT = 3, CURRENT = 4 };
u32 js2_fd_prestat_get(const memory *m, u32 fd, u32 at) {
  if (fd != ROOT && fd != CURRENT) return WASI_BADF;
  store_u32(wasi_at(m, at, 8), 0);
  store_u32(wasi_at(m, at + 4, 4), 1);
  return WASI_OK;
}
u32 js2_fd_prestat_dir_name(const memory *m, u32 fd, u32 at, u32 length) {
  if (fd != ROOT && fd != CURRENT) return WASI_BADF;
  if (length < 1) return WASI_NAMETOOLONG;
  *wasi_at(m, at, 1) = fd == ROOT ? '/' : '.';
  return WASI_OK;
}
typedef struct { int directory; char text[4096]; } path;
COLD u32 wasi_path(const memory *m, u32 fd, u32 at, u32 length, path *to) {
  const u8 *from = wasi_at(m, at, length);
  if (length + 2 > sizeof to->text) return WASI_NAMETOOLONG;
  if (memchr(from, 0, length)) return WASI_INVAL;
  char *text = to->text;
  if (fd == ROOT) *text++ = '/';
  memcpy(text, from, length);
  text[length] = 0;
  to->directory = fd == ROOT || fd == CURRENT ? AT_FDCWD : (int)fd;
  return WASI_OK;
}
u32 js2_path_open(const memory *m, u32 fd, u32 follow, u32 at, u32 length, u32 create, u64 rights, u64 inherited, u32 flags, u32 result) {
  path file;
  (void)inherited;
  u32 error = wasi_path(m, fd, at, length, &file);
  if (error) return error;
  int mode = !(rights & 64) ? O_RDONLY : rights & 2 ? O_RDWR : O_WRONLY;
  mode |= O_CLOEXEC | (follow & 1 ? 0 : O_NOFOLLOW);
  mode |= (create & 1 ? O_CREAT : 0) | (create & 2 ? O_DIRECTORY : 0) | (create & 4 ? O_EXCL : 0) | (create & 8 ? O_TRUNC : 0);
  mode |= (flags & 1 ? O_APPEND : 0) | (flags & 4 ? O_NONBLOCK : 0) | (flags & (2 | 8 | 16) ? O_SYNC : 0);
  int opened = openat(file.directory, file.text, mode, 0666);
  if (opened < 0) return wasi_error();
  store_u32(wasi_at(m, result, 4), (u32)opened);
  return WASI_OK;
}
u32 js2_path_filestat_get(const memory *m, u32 fd, u32 follow, u32 at, u32 length, u32 result) {
  path file;
  struct stat found;
  u32 error = wasi_path(m, fd, at, length, &file);
  if (error) return error;
  if (fstatat(file.directory, file.text, &found, follow & 1 ? 0 : AT_SYMLINK_NOFOLLOW)) return wasi_error();
  u8 *to = wasi_at(m, result, 64);
  memset(to, 0, 64);
  store_u64(to, (u64)found.st_dev);
  store_u64(to + 8, (u64)found.st_ino);
  store_u8(to + 16, S_ISBLK(found.st_mode) ? 1 : S_ISCHR(found.st_mode) ? 2 : S_ISDIR(found.st_mode) ? 3 : S_ISREG(found.st_mode) ? 4 : S_ISLNK(found.st_mode) ? 7 : 0);
  store_u64(to + 24, (u64)found.st_nlink);
  store_u64(to + 32, (u64)found.st_size);
#if defined(__APPLE__)
#define NANOSECONDS(WHICH) ((u64)found.st_##WHICH##timespec.tv_sec * 1000000000u + (u64)found.st_##WHICH##timespec.tv_nsec)
#else
#define NANOSECONDS(WHICH) ((u64)found.st_##WHICH##tim.tv_sec * 1000000000u + (u64)found.st_##WHICH##tim.tv_nsec)
#endif
  store_u64(to + 40, NANOSECONDS(a));
  store_u64(to + 48, NANOSECONDS(m));
  store_u64(to + 56, NANOSECONDS(c));
  return WASI_OK;
}
COLD int wasi_clock(u32 id, u64 *now) {
  struct timespec time;
  if (id > 1 || clock_gettime(id ? CLOCK_MONOTONIC : CLOCK_REALTIME, &time)) return 0;
  *now = (u64)time.tv_sec * 1000000000u + (u64)time.tv_nsec;
  return 1;
}
u32 js2_clock_time_get(const memory *m, u32 id, u64 precision, u32 at) {
  u64 now;
  (void)precision;
  if (!wasi_clock(id, &now)) return WASI_INVAL;
  store_u64(wasi_at(m, at, 8), now);
  return WASI_OK;
}
u32 js2_random_get(const memory *m, u32 at, u32 length) {
  u8 *to = wasi_at(m, at, length);
  while (length) {
    u32 part = length < 256 ? length : 256;
    if (getentropy(to, part)) return wasi_error();
    to += part;
    length -= part;
  }
  return WASI_OK;
}
u32 js2_sched_yield(const memory *m) { (void)m; sched_yield(); return WASI_OK; }
__attribute__((noreturn)) void js2_proc_exit(const memory *m, u32 code) { (void)m; exit((int)code); }
/* Clocks and readable or writable files; one event at least when it returns. */
u32 js2_poll_oneoff(const memory *m, u32 in, u32 out, u32 count, u32 count_at) {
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
