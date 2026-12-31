// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10735) Waiting for files: `files_ready` answers like `poll` of POSIX, but may leave some of more than 256 ready files
// to the next call. A server names the same thousands of sockets again and again, of which few are ready. `poll` looks at
// each of them; Linux can keep them between the calls.

/** Up to here `poll` costs no more than what Linux does for each arriving packet once it keeps the files. */
const FEW_FILES = 64;

export const WAIT_FOR_FILES_C = String.raw`
/* Memory of its own for "count" items; a program that gets none ends. */
COLD void *room_for(void *old, u64 count, size_t size) {
  void *room = realloc(old, count * size);
  if (!room) trap("no memory to wait for files");
  return room;
}
/* The system may refuse more entries than a program may have files: then the halves take turns, and 0 comes early. */
static int poll_all(struct pollfd *entries, u32 count, int ms) {
  int ready = poll(entries, count, ms);
  if (ready >= 0 || errno != EINVAL || count < 2) return ready;
  int first = poll_all(entries, count / 2, 0);
  if (first < 0) return first;
  int second = poll_all(entries + count / 2, count - count / 2, first ? 0 : ms < 10 ? ms : 10);
  return second < 0 ? second : first + second;
}
/* Between threads a file could be closed that another one waits for. */
#if defined(__linux__) && !THREADED
#include <sys/epoll.h>
/*
 * What the kernel keeps in "set": of each file by its number what is waited for ("readers" and "writers" count the
 * entries of the last call), and what the kernel was told. "last" are the entries of that call.
 */
typedef struct { u32 readers, writers; short told, ready; } kept_file;
static struct { int set, differs; struct pollfd *last; u32 count, room; kept_file *files; u32 numbers; } kept = {.set = -1};

/* A child process does so first: it would share the set with its parent. */
COLD void forget_files(void) {
  if (kept.set >= 0) close(kept.set);
  kept.set = -1;
  kept.count = 0;
  if (kept.numbers) memset(kept.files, 0, kept.numbers * sizeof *kept.files);
}
static void count_file(struct pollfd entry, u32 more) {
  if (entry.fd < 0) return;
  if (entry.events & POLLIN) kept.files[entry.fd].readers += more;
  if (entry.events & POLLOUT) kept.files[entry.fd].writers += more;
}
static int tell_kernel(int number) {
  if (number < 0) return 1;
  kept_file *file = &kept.files[number];
  short wanted = (short)((file->readers ? EPOLLIN : 0) | (file->writers ? EPOLLOUT : 0));
  if (wanted == file->told) return 1;
  struct epoll_event event = {.events = (u32)wanted, .data.fd = number};
  if (epoll_ctl(kept.set, !wanted ? EPOLL_CTL_DEL : file->told ? EPOLL_CTL_MOD : EPOLL_CTL_ADD, number, &event)) return 0;
  file->told = wanted;
  return 1;
}
/* A file that is closed leaves the set; its number may stand for another one in the next call. */
static void forget_file(u32 number) {
  if (number >= kept.numbers || !kept.files[number].told) return;
  epoll_ctl(kept.set, EPOLL_CTL_DEL, (int)number, NULL);
  kept.files[number].told = 0;
  kept.differs = 1;
}
static struct pollfd entry_of(const struct pollfd *entries, u32 count, u32 i) {
  return i < count ? entries[i] : (struct pollfd){-1, 0, 0};
}
static int is_same(struct pollfd one, struct pollfd other) { return one.fd == other.fd && one.events == other.events; }
/* Tells the kernel what differs from the last call. Not a file that is always ready, or none at all: these it refuses. */
static int keep_files(const struct pollfd *entries, u32 count) {
  u32 all = count > kept.count ? count : kept.count, from = 0;
  int top = -1;
  while (from < all && is_same(entry_of(entries, count, from), entry_of(kept.last, kept.count, from))) from++;
  if (from == all && !kept.differs) return 1;
  if (count > kept.room) kept.last = room_for(kept.last, kept.room = 2 * count, sizeof *kept.last);
  for (u32 i = from; i < count; i++) if (entries[i].fd > top) top = entries[i].fd;
  if (top >= 0 && (u32)top >= kept.numbers) {
    /* The number of no file may be any. */
    if (fcntl(top, F_GETFD) < 0) return 0;
    u32 numbers = 2 * ((u32)top + 1);
    kept.files = room_for(kept.files, numbers, sizeof *kept.files);
    memset(kept.files + kept.numbers, 0, (numbers - kept.numbers) * sizeof *kept.files);
    kept.numbers = numbers;
  }
  for (u32 i = from; i < kept.count; i++) count_file(kept.last[i], -1u);
  for (u32 i = from; i < count; i++) count_file(entries[i], 1);
  /* After a closed file its number may be anywhere. */
  for (u32 i = kept.differs ? 0 : from; i < all; i++) {
    if (!tell_kernel(entry_of(kept.last, kept.count, i).fd) || !tell_kernel(entry_of(entries, count, i).fd)) return 0;
    if (i < count) kept.last[i] = entries[i];
  }
  kept.count = count;
  kept.differs = 0;
  return 1;
}
static int files_ready(struct pollfd *entries, u32 count, int ms) {
  struct epoll_event events[256];
  /* What is kept stays: a program may wait for one file between two waits for all. */
  if (count <= ${FEW_FILES}) return poll(entries, count, ms);
  if (kept.set < 0) kept.set = epoll_create1(EPOLL_CLOEXEC);
  if (kept.set < 0 || !keep_files(entries, count)) {
    forget_files();
    return poll_all(entries, count, ms);
  }
  int ready = epoll_wait(kept.set, events, 256, ms);
  if (ready <= 0) return ready;
  for (int i = 0; i < ready; i++) kept.files[events[i].data.fd].ready = (short)events[i].events;
  for (u32 i = 0; i < count; i++)
    if (entries[i].fd >= 0) entries[i].revents = kept.files[entries[i].fd].ready & (entries[i].events | POLLERR | POLLHUP);
  for (int i = 0; i < ready; i++) kept.files[events[i].data.fd].ready = 0;
  return ready;
}
#else
static int files_ready(struct pollfd *entries, u32 count, int ms) { return poll_all(entries, count, ms); }
static void forget_file(u32 number) { (void)number; }
COLD void forget_files(void) {}
#endif
`;
