// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The part of a native program that talks to the system, in C; the module itself is LLVM (`module-to-llvm.ts`). It
// keeps WebAssembly's protection without testing addresses: each memory reserves the 8 GiB that a 32 bit address plus
// a 32 bit offset can reach, and only its own pages are accessible. Any other access faults, and the program ends with
// an error.

import { TRAPS } from "./llvm-library.js";

const TEXT = String.raw`#if !defined(__LP64__) || !defined(__BYTE_ORDER__) || __BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__
#error "js2: native programs need a 64 bit little endian system"
#endif
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#ifndef _DARWIN_C_SOURCE
#define _DARWIN_C_SOURCE
#endif
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

typedef uint8_t u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef uint64_t u64;
#define INLINE static inline __attribute__((always_inline, unused))
#define COLD static __attribute__((cold, noinline, unused))

COLD void write_error(const char *text) {
  size_t length = strlen(text);
  while (length) {
    ssize_t written = write(2, text, length);
    if (written <= 0) return;
    text += written;
    length -= (size_t)written;
  }
}
static const char *const trap_reasons[] = {TRAP_REASONS};
/* (#10123) What a program with threads does before it ends early. Whether it told somebody the reason, if there is one. */
static int (*when_ended)(u32 code, const char *reason);
COLD __attribute__((noreturn)) void trap(const char *reason) {
  if (when_ended && when_ended(134, reason)) _exit(134);
  write_error("js2: the program stopped: ");
  write_error(reason);
  write_error("\n");
  _exit(134);
}
/* What a program does first when nothing catches its exception. */
static void (*on_uncaught)(void);
__attribute__((cold, noreturn)) void js2_trap(u32 reason) {
  if (reason == UNCAUGHT && on_uncaught) on_uncaught();
  trap(trap_reasons[reason]);
}

/* Memories */
#define PAGE 65536u
#define RESERVED ((u64)2 * UINT32_MAX + PAGE)
typedef struct { u8 *base; u32 pages, max; } memory;
COLD void memory_reserve(memory *m) {
  int flags = MAP_PRIVATE | MAP_ANON;
#ifdef MAP_NORESERVE
  flags |= MAP_NORESERVE;
#endif
  void *base = mmap(0, RESERVED, PROT_NONE, flags, -1, 0);
  if (base == MAP_FAILED) trap("the system gives no address space for a memory");
  m->base = base;
  if (m->pages && mprotect(base, (size_t)m->pages * PAGE, PROT_READ | PROT_WRITE)) trap("out of memory");
}
u32 js2_memory_grow(memory *m, u32 more) {
  u32 before = m->pages;
  if (more > m->max - before) return UINT32_MAX;
  if (more && mprotect(m->base + (u64)before * PAGE, (size_t)more * PAGE, PROT_READ | PROT_WRITE)) return UINT32_MAX;
  m->pages = before + more;
  return before;
}
#define ACCESS(T)                                                                                \
  INLINE T load_##T(const u8 *at) { T value; memcpy(&value, at, sizeof value); return value; }   \
  INLINE void store_##T(u8 *at, T value) { memcpy(at, &value, sizeof value); }
ACCESS(u8) ACCESS(u16) ACCESS(u32) ACCESS(u64)

/* Faults: the address tells an access outside a memory from an exhausted stack. */
extern memory *const js2_memories[];
extern const u32 js2_memory_count;
static memory *const *own_memories;
static u32 own_memory_count;
static u8 fault_stack[65536];
static u8 *stack_top;
static void on_fault(int number, siginfo_t *info, void *context) {
  (void)context;
  u8 *at = info->si_addr;
  for (u32 i = 0; i < own_memory_count; i++)
    if (at >= own_memories[i]->base && at < own_memories[i]->base + RESERVED) trap("memory access out of bounds");
  struct rlimit limit;
  if (getrlimit(RLIMIT_STACK, &limit) == 0 && at < stack_top &&
      (limit.rlim_cur == RLIM_INFINITY || (u64)(stack_top - at) < limit.rlim_cur + PAGE))
    trap("call stack exhausted");
  signal(number, SIG_DFL);
  raise(number);
}
static void on_missing_instruction(int number) {
  (void)number;
  trap("this processor lacks an instruction the program was built with; build it with --native-cpu for this one");
}
COLD void catch_faults(void) {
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
/* Everything a program needs before its first instruction. */
void js2_initialize(void);
static void enter_module(memory *const *memories, u32 count, void (*initialize)(void)) {
  own_memories = memories;
  own_memory_count = count;
  for (u32 i = 0; i < count; i++) memory_reserve(memories[i]);
  initialize();
}
static int argument_count;
static char **arguments;
static __attribute__((noinline)) void js2_prepare(int count, char **list) {
  stack_top = (u8 *)__builtin_frame_address(0) + PAGE;
  argument_count = count;
  arguments = list;
  catch_faults();
  enter_module(js2_memories, js2_memory_count, js2_initialize);
}
`;

const DEFINITIONS = `#define TRAP_REASONS ${TRAPS.map((reason) => JSON.stringify(reason)).join(", ")}
#define UNCAUGHT ${TRAPS.indexOf("uncaught exception")}
`;
export const RUNTIME_C = `${DEFINITIONS}${TEXT}`;

export const MAIN_C = String.raw`
void js2__start(void);
int main(int argc, char **argv) {
  js2_prepare(argc, argv);
  js2__start();
  return 0;
}
`;
