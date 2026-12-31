// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The system calls of `wasi_snapshot_preview1` that a program of js2 uses, over POSIX
// or what `system/windows-c.ts` gives in its place. A program that imports anything
// else is refused while it is compiled.

import { THREAD_ERROR_STREAM } from "../shared/contracts/thread-host.js";
import { HOST_CALL_PARAMETERS, hostParameterType } from "../shared/contracts/system-calls.js";
import { WAIT_FOR_FILES_C } from "./wait-for-files-c.js";

/** The parameters of every call; all but `proc_exit` answer an error number, an `i32`. */
export const WASI_FUNCTIONS: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  ...Object.entries(HOST_CALL_PARAMETERS).map(([name, types]) => [name, types.map(hostParameterType)] as const),
  ["clock_time_get", ["i32", "i64", "i32"]],
  ["fd_seek", ["i32", "i64", "i32", "i32"]],
  ["proc_exit", ["i32"]],
  ["random_get", ["i32", "i32"]],
  ["sched_yield", []],
]);

export const WASI_RUNTIME_C = String.raw`${WAIT_FOR_FILES_C}
/* System calls. Every address comes from the program and is tested. */
enum { WASI_OK = 0, WASI_BADF = 8, WASI_INVAL = 28, WASI_IO = 29, WASI_NOENT = 44, WASI_NAMETOOLONG = 37 };
/* The number that WASI gives an error of the system. */
#define ERRORS(E) E(EACCES, 2) E(EAGAIN, 6) E(EBADF, WASI_BADF) E(EBUSY, 10) E(ECONNABORTED, 13) E(ECONNRESET, 15)      \
  E(EEXIST, 20) E(EFBIG, 22) E(EHOSTUNREACH, 23) E(ENOBUFS, 42) E(ENOTCONN, 53) E(ETIMEDOUT, 73)           \
  E(EINTR, 27) E(EINVAL, WASI_INVAL) E(EISDIR, 31) E(ELOOP, 32) E(EMFILE, 33) E(EMLINK, 34)                 \
  E(ENAMETOOLONG, WASI_NAMETOOLONG) E(ENFILE, 41) E(ENOENT, WASI_NOENT) E(ENOMEM, 48) E(ENOSPC, 51)         \
  E(ENOTDIR, 54) E(ENOTEMPTY, 55) E(ENOTSUP, 58) E(EPERM, 63) E(EPIPE, 64) E(EROFS, 69) E(ESPIPE, 70) E(EXDEV, 75)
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
typedef struct { struct iovec parts[16]; int count; } vector;
static vector wasi_vector(const memory *m, u32 list, u32 count) {
  vector all = {{{m->base, 0}}, 0};
  for (u32 i = 0; i < count && all.count < 16; i++) {
    const u8 *entry = wasi_at(m, list + 8 * i, 8);
    u32 length = load_u32(entry + 4);
    if (length) all.parts[all.count++] = (struct iovec){wasi_at(m, load_u32(entry), length), length};
  }
  if (!all.count) all.count = 1;
  return all;
}
static u32 wasi_done(const memory *m, ssize_t done, u32 done_at) {
  if (done < 0) return wasi_error();
  store_u32(wasi_at(m, done_at, 4), (u32)done);
  return WASI_OK;
}
#ifdef JS2_THREADS
void js2_keep_error(const void *text, size_t length);
#endif
u32 js2_fd_write(const memory *m, u32 fd, u32 list, u32 count, u32 done) {
  vector all = wasi_vector(m, list, count);
#ifdef JS2_THREADS
  if (fd == ${THREAD_ERROR_STREAM}) {
    ssize_t size = 0;
    for (int i = 0; i < all.count; i++) {
      js2_keep_error(all.parts[i].iov_base, all.parts[i].iov_len);
      size += (ssize_t)all.parts[i].iov_len;
    }
    return wasi_done(m, size, done);
  }
#endif
  return wasi_done(m, writev((int)fd, all.parts, all.count), done);
}
u32 js2_fd_read(const memory *m, u32 fd, u32 list, u32 count, u32 done) {
  vector all = wasi_vector(m, list, count);
  return wasi_done(m, readv((int)fd, all.parts, all.count), done);
}
u32 js2_fd_pwrite(const memory *m, u32 fd, u32 list, u32 count, u64 from, u32 done) {
  vector all = wasi_vector(m, list, count);
  return wasi_done(m, pwritev((int)fd, all.parts, all.count, (off_t)from), done);
}
u32 js2_fd_pread(const memory *m, u32 fd, u32 list, u32 count, u64 from, u32 done) {
  vector all = wasi_vector(m, list, count);
  return wasi_done(m, preadv((int)fd, all.parts, all.count, (off_t)from), done);
}
u32 js2_fd_seek(const memory *m, u32 fd, u64 offset, u32 from, u32 at) {
  if (from > 2) return WASI_INVAL;
  off_t reached = lseek((int)fd, (off_t)offset, from == 0 ? SEEK_SET : from == 1 ? SEEK_CUR : SEEK_END);
  if (reached < 0) return wasi_error();
  store_u64(wasi_at(m, at, 8), (u64)reached);
  return WASI_OK;
}
u32 js2_fd_close(const memory *m, u32 fd) { (void)m; forget_file(fd); return close((int)fd) ? wasi_error() : WASI_OK; }
/*
 * Files. A program may open what its user may: the granted directories are the root, 3, and the current one, 4. They
 * are numbers only; the descriptors of opened files start above them.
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
  if (!length) return WASI_NOENT;
  if (length > sizeof to->text - 2) return WASI_NAMETOOLONG;
  if (memchr(from, 0, length)) return WASI_INVAL;
  char *text = to->text;
  if (fd == ROOT) *text++ = '/';
  memcpy(text, from, length);
  text[length] = 0;
  to->directory = fd == ROOT || fd == CURRENT ? AT_FDCWD : (int)fd;
  return WASI_OK;
}
/* Answers a new descriptor, above the numbers of the granted directories. */
COLD u32 wasi_opened(const memory *m, int opened, u32 result) {
  if (opened < 0) return wasi_error();
  if (opened <= CURRENT) {
    int above = fcntl(opened, F_DUPFD_CLOEXEC, CURRENT + 1);
    u32 error = above < 0 ? wasi_error() : WASI_OK;
    close(opened);
    if (error) return error;
    opened = above;
  }
  store_u32(wasi_at(m, result, 4), (u32)opened);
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
  return wasi_opened(m, openat(file.directory, file.text, mode, 0666), result);
}
COLD u8 wasi_type(mode_t mode) {
  return S_ISBLK(mode) ? 1 : S_ISCHR(mode) ? 2 : S_ISDIR(mode) ? 3 : S_ISREG(mode) ? 4 : S_ISSOCK(mode) ? 6 : S_ISLNK(mode) ? 7 : 0;
}
COLD u32 wasi_stat(const memory *m, struct stat found, u32 result) {
  u8 *to = wasi_at(m, result, 64);
  memset(to, 0, 64);
  store_u64(to, (u64)found.st_dev);
  store_u64(to + 8, (u64)found.st_ino);
  store_u8(to + 16, wasi_type(found.st_mode));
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
u32 js2_path_filestat_get(const memory *m, u32 fd, u32 follow, u32 at, u32 length, u32 result) {
  path file;
  struct stat found;
  u32 error = wasi_path(m, fd, at, length, &file);
  if (error) return error;
  if (fstatat(file.directory, file.text, &found, follow & 1 ? 0 : AT_SYMLINK_NOFOLLOW)) return wasi_error();
  return wasi_stat(m, found, result);
}
u32 js2_fd_filestat_get(const memory *m, u32 fd, u32 result) {
  struct stat found;
  return fstat((int)fd, &found) ? wasi_error() : wasi_stat(m, found, result);
}
/* Only the kind: a program asks which of its descriptors are sockets, those that it was started with. */
u32 js2_fd_fdstat_get(const memory *m, u32 fd, u32 result) {
  struct stat found;
  u8 *to = wasi_at(m, result, 24);
  memset(to, 0, 24);
  int is_open = !fstat((int)fd, &found);
  /* A socket may have the number of a granted directory: no call takes both. */
  if ((fd == ROOT || fd == CURRENT) && !(is_open && S_ISSOCK(found.st_mode))) store_u8(to, wasi_type(S_IFDIR));
  else if (is_open) store_u8(to, wasi_type(found.st_mode));
  else return wasi_error();
  return WASI_OK;
}
u32 js2_sock_accept(const memory *m, u32 fd, u32 flags, u32 result) {
  int socket = accept((int)fd, NULL, NULL);
  if (socket >= 0 && flags & 4) fcntl(socket, F_SETFL, O_NONBLOCK);
  return wasi_opened(m, socket, result);
}
u32 js2_sock_shutdown(const memory *m, u32 fd, u32 how) {
  (void)m;
  return shutdown((int)fd, how == 3 ? SHUT_RDWR : how == 2 ? SHUT_WR : SHUT_RD) ? wasi_error() : WASI_OK;
}
u32 js2_fd_filestat_set_size(const memory *m, u32 fd, u64 size) { (void)m; return ftruncate((int)fd, (off_t)size) ? wasi_error() : WASI_OK; }
u32 js2_fd_sync(const memory *m, u32 fd) { (void)m; return fsync((int)fd) ? wasi_error() : WASI_OK; }
/* The bits of set are for a given time and for the present one, first of the access, then of the change. */
COLD struct timespec wasi_time(u64 time, u32 set) {
  if (set & 2) return (struct timespec){0, UTIME_NOW};
  if (!(set & 1)) return (struct timespec){0, UTIME_OMIT};
  return (struct timespec){(time_t)(time / 1000000000u), (long)(time % 1000000000u)};
}
u32 js2_fd_filestat_set_times(const memory *m, u32 fd, u64 access, u64 change, u32 set) {
  struct timespec times[2] = {wasi_time(access, set), wasi_time(change, set >> 2)};
  (void)m;
  return futimens((int)fd, times) ? wasi_error() : WASI_OK;
}
u32 js2_path_filestat_set_times(const memory *m, u32 fd, u32 follow, u32 at, u32 length, u64 access, u64 change, u32 set) {
  path file;
  struct timespec times[2] = {wasi_time(access, set), wasi_time(change, set >> 2)};
  u32 error = wasi_path(m, fd, at, length, &file);
  if (error) return error;
  return utimensat(file.directory, file.text, times, follow & 1 ? 0 : AT_SYMLINK_NOFOLLOW) ? wasi_error() : WASI_OK;
}
u32 js2_path_create_directory(const memory *m, u32 fd, u32 at, u32 length) {
  path file;
  u32 error = wasi_path(m, fd, at, length, &file);
  return error ? error : mkdirat(file.directory, file.text, 0777) ? wasi_error() : WASI_OK;
}
COLD u32 wasi_remove(const memory *m, u32 fd, u32 at, u32 length, int kind) {
  path file;
  u32 error = wasi_path(m, fd, at, length, &file);
  return error ? error : unlinkat(file.directory, file.text, kind) ? wasi_error() : WASI_OK;
}
u32 js2_path_remove_directory(const memory *m, u32 fd, u32 at, u32 length) { return wasi_remove(m, fd, at, length, AT_REMOVEDIR); }
u32 js2_path_unlink_file(const memory *m, u32 fd, u32 at, u32 length) { return wasi_remove(m, fd, at, length, 0); }
u32 js2_path_rename(const memory *m, u32 fd, u32 at, u32 length, u32 to_fd, u32 to_at, u32 to_length) {
  path from, to;
  u32 error = wasi_path(m, fd, at, length, &from);
  if (!error) error = wasi_path(m, to_fd, to_at, to_length, &to);
  return error ? error : renameat(from.directory, from.text, to.directory, to.text) ? wasi_error() : WASI_OK;
}
u32 js2_path_link(const memory *m, u32 fd, u32 follow, u32 at, u32 length, u32 to_fd, u32 to_at, u32 to_length) {
  path from, to;
  u32 error = wasi_path(m, fd, at, length, &from);
  if (!error) error = wasi_path(m, to_fd, to_at, to_length, &to);
  if (error) return error;
  return linkat(from.directory, from.text, to.directory, to.text, follow & 1 ? AT_SYMLINK_FOLLOW : 0) ? wasi_error() : WASI_OK;
}
u32 js2_path_symlink(const memory *m, u32 at, u32 length, u32 fd, u32 to_at, u32 to_length) {
  path from, to;
  /* The text of the link stays as it is, so it belongs to no directory. */
  u32 error = wasi_path(m, CURRENT, at, length, &from);
  if (!error) error = wasi_path(m, fd, to_at, to_length, &to);
  return error ? error : symlinkat(from.text, to.directory, to.text) ? wasi_error() : WASI_OK;
}
u32 js2_path_readlink(const memory *m, u32 fd, u32 at, u32 length, u32 to_at, u32 to_length, u32 done) {
  path file;
  u8 *to = wasi_at(m, to_at, to_length);
  u32 error = wasi_path(m, fd, at, length, &file);
  return error ? error : wasi_done(m, readlinkat(file.directory, file.text, (char *)to, to_length), done);
}
/* The entries behind the first skipped, as many as there is room for; the last may be cut off. */
u32 js2_fd_readdir(const memory *m, u32 fd, u32 at, u32 length, u64 skipped, u32 used_at) {
  u8 *to = wasi_at(m, at, length);
  u32 used = 0;
  int own = openat((int)fd, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  DIR *all = own < 0 ? NULL : fdopendir(own);
  if (!all) {
    u32 error = wasi_error();
    if (own >= 0) close(own);
    return error;
  }
  u64 place = 0;
  for (struct dirent *entry; used < length && (entry = readdir(all));) {
    if (place++ < skipped) continue;
    struct stat found;
    u32 named = (u32)strlen(entry->d_name), room = length - used;
    u8 head[24] = {0};
    store_u64(head, place);
    store_u64(head + 8, (u64)entry->d_ino);
    store_u32(head + 16, named);
    if (!fstatat(own, entry->d_name, &found, AT_SYMLINK_NOFOLLOW)) store_u8(head + 20, wasi_type(found.st_mode));
    memcpy(to + used, head, room < 24 ? room : 24);
    used += room < 24 ? room : 24;
    room = length - used;
    memcpy(to + used, entry->d_name, named < room ? named : room);
    used += named < room ? named : room;
  }
  closedir(all);
  store_u32(wasi_at(m, used_at, 4), used);
  return WASI_OK;
}
COLD int wasi_clock(u32 id, u64 *now) {
  struct timespec time;
  if (id > 1 || clock_gettime(id ? CLOCK_MONOTONIC : CLOCK_REALTIME, &time)) return 0;
  *now = (u64)time.tv_sec * 1000000000u + (u64)time.tv_nsec;
  return 1;
}
/* The embedder ABI uses milliseconds and unsigned 32-bit samples, both as doubles. */
static double milliseconds(u32 id) {
  u64 now;
  if (!wasi_clock(id, &now)) trap("clock unavailable");
  return id ? (double)now / 1000000.0 : (double)(now / 1000000u);
}
double js2___date_now(void) { return milliseconds(0); }
double js2___monotonic_now(void) { return milliseconds(1); }
double js2___random_bits(void) {
  u32 bits;
  return getentropy(&bits, sizeof(bits)) ? __builtin_nan("") : (double)bits;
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
__attribute__((noreturn)) void js2_proc_exit(const memory *m, u32 code) {
  (void)m;
  if (when_ended) when_ended(code, 0);
  exit((int)code);
}
typedef struct { u64 userdata, after; u8 kind; } wanted_event;
static u32 wait_for(const memory *m, const u8 *entry, u32 out, u32 count, u32 count_at, wanted_event *wanted, struct pollfd *files) {
  u64 first = UINT64_MAX, begin, now, passed = 0;
  /* All of it is read first: the events may lie in the same place. */
  for (u32 i = 0; i < count; i++, entry += 48) {
    u8 kind = load_u8(entry + 8);
    u64 after = UINT64_MAX;
    files[i] = (struct pollfd){-1, 0, 0};
    if (kind == 0) {
      after = load_u64(entry + 24);
      if (!wasi_clock(load_u32(entry + 16), &now)) return WASI_INVAL;
      if (load_u16(entry + 40) & 1) after = after > now ? after - now : 0;
      if (after < first) first = after;
    } else if (kind <= 2) {
      files[i] = (struct pollfd){(int)load_u32(entry + 16), kind == 1 ? POLLIN : POLLOUT, 0};
    } else return WASI_INVAL;
    wanted[i].userdata = load_u64(entry);
    wanted[i].after = after;
    wanted[i].kind = kind;
  }
  wasi_clock(1, &begin);
  int ready;
  for (;;) {
    /* Rounded up, so that a timer is not early. A longer wait comes in parts. */
    u64 left = first - passed;
    int ms = left > 1000000000000000u ? 1000000000 : (int)((left + 999999) / 1000000);
    ready = files_ready(files, count, ms);
    if (ready > 0) break;
    if (ready < 0 && errno != EINTR) return wasi_error();
    wasi_clock(1, &now);
    passed = now - begin;
    if (passed >= first) break;
  }
  u32 events = 0;
  for (u32 i = 0; i < count; i++) {
    if (wanted[i].kind ? !files[i].revents : ready > 0 || wanted[i].after > passed) continue;
    u8 *event = wasi_at(m, out + 32 * events++, 32);
    memset(event, 0, 32);
    store_u64(event, wanted[i].userdata);
    store_u16(event + 8, files[i].revents & POLLNVAL ? WASI_BADF : WASI_OK);
    store_u8(event + 10, wanted[i].kind);
    if (wanted[i].kind) { store_u64(event + 16, 1); store_u16(event + 24, files[i].revents & POLLHUP ? 1 : 0); }
  }
  store_u32(wasi_at(m, count_at, 4), events);
  return WASI_OK;
}
/* Clocks and readable or writable files; one event at least when it returns. */
u32 js2_poll_oneoff(const memory *m, u32 in, u32 out, u32 count, u32 count_at) {
  if (!count) return WASI_INVAL;
  const u8 *entries = wasi_at(m, in, 48 * (u64)count);
  wanted_event *wanted = room_for(NULL, count, sizeof *wanted + sizeof(struct pollfd));
  u32 error = wait_for(m, entries, out, count, count_at, wanted, (struct pollfd *)(wanted + count));
  free(wanted);
  return error;
}
`;
