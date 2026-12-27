// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What `runtime-c.ts` uses of a system, for Linux and macOS. `wasi-c.ts` calls the functions of POSIX themselves.

export const POSIX_C = String.raw`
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
#include <sys/random.h>
#endif
extern char **environ;

COLD int64_t system_write_error(const char *text, size_t length) { return write(2, text, length); }
COLD __attribute__((noreturn)) void system_exit(int status) { _exit(status); }
COLD u8 *memory_range(u64 length) {
  int flags = MAP_PRIVATE | MAP_ANON;
#ifdef MAP_NORESERVE
  flags |= MAP_NORESERVE;
#endif
  void *base = mmap(0, length, PROT_NONE, flags, -1, 0);
  return base == MAP_FAILED ? NULL : base;
}
COLD int memory_open(u8 *at, u64 length) { return mprotect(at, length, PROT_READ | PROT_WRITE); }

/* Faults: the address tells an access outside a memory from an exhausted stack. */
static u8 fault_stack[65536];
static u8 *stack_top;
static void on_fault(int number, siginfo_t *info, void *context) {
  (void)context;
  u8 *at = info->si_addr;
  if (is_in_memory(at)) trap(OUT_OF_BOUNDS);
  struct rlimit limit;
  if (getrlimit(RLIMIT_STACK, &limit) == 0 && at < stack_top &&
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
  stack_t stack = {.ss_sp = fault_stack, .ss_size = sizeof fault_stack};
  sigaltstack(&stack, 0);
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_sigaction = on_fault;
  action.sa_flags = SA_SIGINFO | SA_ONSTACK;
  sigaction(SIGSEGV, &action, 0);
  sigaction(SIGBUS, &action, 0);
  signal(SIGILL, on_missing_instruction);
  /* Who writes to a closed pipe gets an error number, as in every host of WASI. */
  signal(SIGPIPE, SIG_IGN);
}
`;
