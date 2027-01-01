// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The part of a native program that talks to the system, in C; the module itself is LLVM (`module-to-llvm.ts`). It
// keeps WebAssembly's protection without testing addresses: each memory reserves the 8 GiB that a 32 bit address plus
// a 32 bit offset can reach, and only its own pages are accessible. Any other access faults, and the program ends with
// an error.

import { TRAPS } from "./llvm-library.js";
import { posixC } from "./system/posix-c.js";
import { WINDOWS_C } from "./system/windows-c.js";

const before = (
  threaded: boolean,
) => String.raw`#if __SIZEOF_POINTER__ != 8 || !defined(__BYTE_ORDER__) || __BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__
#error "js2: native programs need a 64 bit little endian system"
#endif
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#ifndef _DARWIN_C_SOURCE
#define _DARWIN_C_SOURCE
#endif
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

typedef uint8_t u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef uint64_t u64;
#define INLINE static inline __attribute__((always_inline, unused))
#define COLD static __attribute__((cold, noinline, unused))
#define THREADED ${threaded ? 1 : 0}
#define PER_THREAD ${threaded ? "_Thread_local" : ""}

/* Why a program stops, for faults that the system reports. */
COLD __attribute__((noreturn)) void trap(const char *reason);
#define OUT_OF_BOUNDS "memory access out of bounds"
#define STACK_EXHAUSTED "call stack exhausted"
#define MISSING_INSTRUCTION \
  "this processor lacks an instruction the program was built with; build it with --native-cpu for this one"

/* Memories */
#define PAGE 65536u
/* What a memory grows by from this size on may have large pages. */
#define MANY_PAGES 1024u
#define RESERVED (((u64)2 << 32) + PAGE)
typedef struct { u8 *base; ${threaded ? "_Atomic u32 pages; u32 max" : "u32 pages, max"}; } memory;
extern memory *const js2_memories[];
extern const u32 js2_memory_count;
/* Those of the module that runs: a thread runs another one than the program does at first. */
static memory *const *own_memories;
static u32 own_memory_count;
COLD int is_in_memory(const u8 *at) {
  for (u32 i = 0; i < own_memory_count; i++)
    if (at >= own_memories[i]->base && at < own_memories[i]->base + RESERVED) return 1;
  return 0;
}
`;

const common = (threaded: boolean) => String.raw`
COLD void write_error(const char *text) {
  size_t length = strlen(text);
  while (length) {
    int64_t written = system_write_error(text, length);
    if (written <= 0) return;
    text += written;
    length -= (size_t)written;
  }
}
static const char *const trap_reasons[] = {TRAP_REASONS};
/* (#10123) What a program with threads does before it ends early. Whether it told somebody the reason, if there is one. */
static int (*when_ended)(u32 code, const char *reason);
COLD __attribute__((noreturn)) void trap(const char *reason) {
  if (when_ended && when_ended(134, reason)) system_exit(134);
  write_error("js2: the program stopped: ");
  write_error(reason);
  write_error("\n");
  system_exit(134);
}
/* What a program does first when nothing catches its exception. */
static void (*on_uncaught)(void);
__attribute__((cold, noreturn)) void js2_trap(u32 reason) {
  if (reason == UNCAUGHT && on_uncaught) on_uncaught();
  trap(trap_reasons[reason]);
}

COLD void memory_reserve(memory *m) {
  m->base = memory_range(RESERVED);
  if (!m->base) trap("the system gives no address space for a memory");
  if (m->pages && memory_open(m->base, (u64)m->pages * PAGE)) trap("out of memory");
}
${threaded ? "static u32 grow_locked" : "u32 js2_memory_grow"}(memory *m, u32 more) {
  u32 before = m->pages;
  if (more > m->max - before) return UINT32_MAX;
  if (more && memory_open(m->base + (u64)before * PAGE, (u64)more * PAGE)) return UINT32_MAX;
  if (before >= MANY_PAGES) memory_in_large_pages(m->base + (u64)before * PAGE, (u64)more * PAGE);
  m->pages = before + more;
  return before;
}
${threaded ? SHARED_GROW : ""}#define ACCESS(T)                                                                                \
  INLINE T load_##T(const u8 *at) { T value; memcpy(&value, at, sizeof value); return value; }   \
  INLINE void store_##T(u8 *at, T value) { memcpy(at, &value, sizeof value); }
ACCESS(u8) ACCESS(u16) ACCESS(u32) ACCESS(u64)

/* What a memory begins with, on whole pages of the program's file. Nothing else reads them there. */
__attribute__((cold, noinline)) void js2_memory_image(u8 *at, const u8 *from, u64 length) {
  if (memory_move(at, from, length)) memcpy(at, from, length);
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
  system_start(&count, &list);
  argument_count = count;
  arguments = list;
  enter_module(js2_memories, js2_memory_count, js2_initialize);
}
`;

/* Serialize committing pages and publishing their new count. Readers use atomic loads. */
const SHARED_GROW = String.raw`#include <pthread.h>
static pthread_mutex_t grow_lock = PTHREAD_MUTEX_INITIALIZER;
u32 js2_memory_grow(memory *m, u32 more) {
  pthread_mutex_lock(&grow_lock);
  u32 before = grow_locked(m, more);
  pthread_mutex_unlock(&grow_lock);
  return before;
}
`;

/** One text for every system: clang picks its part. */
const runtime = (threaded: boolean) =>
  [
    `#define TRAP_REASONS ${TRAPS.map((reason) => JSON.stringify(reason)).join(", ")}`,
    `#define UNCAUGHT ${TRAPS.indexOf("uncaught exception")}`,
    before(threaded),
    "#ifdef _WIN32",
    WINDOWS_C,
    "#else",
    posixC(threaded),
    "#endif",
    common(threaded),
  ].join("\n");

export const RUNTIME_C = runtime(false);
export const THREADED_RUNTIME_C = runtime(true);

/**
 * (#10767) The functions of a library count no stack (`count-stack-depth.ts`), and clang's frames are large without the
 * optimizer. Linux lets the stack grow up to the limit of the moment, and keeps 128 MB of addresses free for it.
 */
export const DEEP_STACK_C = String.raw`
#include <sys/resource.h>
#define DEEP_STACK ((rlim_t)120 << 20)
__attribute__((constructor)) static void deepen_stack(void) {
  struct rlimit stack;
  if (getrlimit(RLIMIT_STACK, &stack) != 0 || stack.rlim_cur >= DEEP_STACK) return;
  stack.rlim_cur = stack.rlim_max < DEEP_STACK ? stack.rlim_max : DEEP_STACK;
  setrlimit(RLIMIT_STACK, &stack);
}
`;

export const MAIN_C = String.raw`
void js2__start(void);
int main(int argc, char **argv) {
  js2_prepare(argc, argv);
  js2__start();
  return 0;
}
`;
