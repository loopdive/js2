// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What `runtime-c.ts` uses of a system, for Linux and macOS. `wasi-c.ts` calls the functions of POSIX themselves.

const FAULT_STACK = String.raw`  stack_t stack = {.ss_sp = fault_stack, .ss_size = sizeof fault_stack};
  sigaltstack(&stack, 0);`;

export const posixC = (threaded: boolean) => String.raw`
#include <dirent.h>
#include <fcntl.h>
#include <poll.h>
#include <sched.h>
#include <signal.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <limits.h>
#include <mach/mach.h>
#include <sys/random.h>
#endif
extern char **environ;

COLD int64_t system_write_error(const char *text, size_t length) { return write(2, text, length); }
COLD __attribute__((noreturn)) void system_exit(int status) { _exit(status); }
#define LARGE_PAGE ((u64)2 << 20)
/* It begins where a large page does. */
COLD u8 *memory_range(u64 length) {
  int flags = MAP_PRIVATE | MAP_ANON;
#ifdef MAP_NORESERVE
  flags |= MAP_NORESERVE;
#endif
  u8 *all = mmap(0, length + LARGE_PAGE, PROT_NONE, flags, -1, 0);
  if (all == MAP_FAILED) return NULL;
  u64 before = -(uintptr_t)all % LARGE_PAGE;
  if (before) munmap(all, before);
  munmap(all + before + length, LARGE_PAGE - before);
  return all + before;
}
COLD int memory_open(u8 *at, u64 length) { return mprotect(at, length, PROT_READ | PROT_WRITE); }
/* Fewer misses in the table of pages for what a program with much memory reads all over the place. Linux gives such pages
 * only on request on most machines. Where it does not, nothing is lost. */
COLD void memory_in_large_pages(u8 *at, u64 length) {
#ifdef MADV_HUGEPAGE
  madvise(at, length, MADV_HUGEPAGE);
#else
  (void)at, (void)length;
#endif
}
/* The pages of the file are read when they are used, and copied when they are written. */
COLD int memory_move(u8 *to, const u8 *from, u64 length) {
  u64 page = (u64)sysconf(_SC_PAGESIZE);
  if (((uintptr_t)to | (uintptr_t)from | length) % page) return -1;
#if defined(__APPLE__)
  return vm_copy(mach_task_self(), (vm_address_t)from, length, (vm_address_t)to);
#elif defined(__linux__)
  if (mremap((void *)from, length, length, MREMAP_MAYMOVE | MREMAP_FIXED, to) == MAP_FAILED) return -1;
  if (memory_open(to, length)) trap("out of memory");
  return 0;
#else
  return -1;
#endif
}

/* Faults: the address tells an access outside a memory from an exhausted stack. */
static PER_THREAD u8 fault_stack[65536];
static PER_THREAD u8 *stack_top;
${threaded ? WORKER_STACK : ""}static void on_fault(int number, siginfo_t *info, void *context) {
  (void)context;
  u8 *at = info->si_addr;
  if (is_in_memory(at)) trap(OUT_OF_BOUNDS);
  struct rlimit limit;
  if (${threaded ? "stack_limit(&limit)" : "getrlimit(RLIMIT_STACK, &limit) == 0"} && at < stack_top &&
      (limit.rlim_cur == RLIM_INFINITY || (u64)(stack_top - at) < limit.rlim_cur + PAGE))
    trap(STACK_EXHAUSTED);
  signal(number, SIG_DFL);
  raise(number);
}
static void on_missing_instruction(int number) {
  (void)number;
  trap(MISSING_INSTRUCTION);
}
COLD void system_start(int *count, char ***list) {
  (void)count, (void)list;
  stack_top = (u8 *)__builtin_frame_address(0) + PAGE;
${FAULT_STACK}
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_sigaction = on_fault;
  action.sa_flags = SA_SIGINFO | SA_ONSTACK;
  sigaction(SIGSEGV, &action, 0);
  sigaction(SIGBUS, &action, 0);
  signal(SIGILL, on_missing_instruction);
  /* Who writes to a closed pipe gets an error number, as in every host of WASI. */
  signal(SIGPIPE, SIG_IGN);
  /* A system lets a program open few files at first, often 1024, and more on request; Node asks for them too. */
  struct rlimit files;
  if (getrlimit(RLIMIT_NOFILE, &files)) return;
  files.rlim_cur = files.rlim_max;
#if defined(__APPLE__)
  if (files.rlim_cur > OPEN_MAX) files.rlim_cur = OPEN_MAX;
#endif
  setrlimit(RLIMIT_NOFILE, &files);
}
`;

/* Signal dispositions belong to the process, but each pthread needs its own alternate stack.
 * RLIMIT_STACK describes the main thread. The host chooses each worker's stack size. */
const WORKER_STACK = String.raw`static _Thread_local size_t worker_bytes;
static int stack_limit(struct rlimit *limit) {
  if (!worker_bytes) return getrlimit(RLIMIT_STACK, limit) == 0;
  limit->rlim_cur = worker_bytes;
  return 1;
}
void js2_worker_stack(size_t size) {
  worker_bytes = size;
  stack_top = (u8 *)__builtin_frame_address(0);
${FAULT_STACK}
}
`;
