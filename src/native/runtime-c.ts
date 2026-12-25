// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The C text in front of every translated module. It keeps WebAssembly's protection without testing addresses: each
// memory reserves the 8 GiB that a 32 bit address plus a 32 bit offset can reach, and only its own pages are
// accessible. Any other access faults, and the program ends with an error.

export const RUNTIME_C = String.raw`#if !defined(__LP64__) || !defined(__BYTE_ORDER__) || __BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__
#error "js2: native programs need a 64 bit little endian system"
#endif
#if defined(__FAST_MATH__)
#error "js2: native programs must not be built with -ffast-math"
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
typedef int8_t s8;
typedef int16_t s16;
typedef int32_t s32;
typedef int64_t s64;
typedef float f32;
typedef double f64;
#define U64(x) UINT64_C(x)
#define UNLIKELY(x) __builtin_expect(!!(x), 0)
#define INLINE static inline __attribute__((always_inline, unused))
#define COLD static __attribute__((cold, noinline, unused))
#if defined(__has_attribute)
#if __has_attribute(musttail)
#define TAIL_CALL __attribute__((musttail)) return
#endif
#endif
#ifndef TAIL_CALL
#define TAIL_CALL return
#endif

COLD void write_error(const char *text) {
  size_t length = strlen(text);
  while (length) {
    ssize_t written = write(2, text, length);
    if (written <= 0) return;
    text += written;
    length -= (size_t)written;
  }
}
COLD __attribute__((noreturn)) void trap(const char *reason) {
  write_error("js2: the program stopped: ");
  write_error(reason);
  write_error("\n");
  _exit(134);
}

/* Functions as values and tables of them. Signature 0 is the null reference. */
typedef void (*any_function)(void);
typedef struct { any_function code; u32 signature; } function_ref;
typedef struct { function_ref *entries; u32 size; } table;
COLD __attribute__((noreturn)) void trap_call(function_ref callee) {
  trap(callee.signature ? "indirect call of a function with another signature" : "call of a null function");
}
INLINE function_ref table_get(const table *t, u32 index) {
  if (UNLIKELY(index >= t->size)) trap("table access out of bounds");
  return t->entries[index];
}
INLINE void table_set(const table *t, u32 index, function_ref value) {
  if (UNLIKELY(index >= t->size)) trap("table access out of bounds");
  t->entries[index] = value;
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
static __attribute__((unused, noinline)) u32 memory_grow(memory *m, u32 more) {
  u32 before = m->pages;
  if (more > m->max - before) return UINT32_MAX;
  if (more && mprotect(m->base + (u64)before * PAGE, (size_t)more * PAGE, PROT_READ | PROT_WRITE)) return UINT32_MAX;
  m->pages = before + more;
  return before;
}
INLINE void memory_check(const memory *m, u32 at, u32 length) {
  if (UNLIKELY((u64)at + length > (u64)m->pages * PAGE)) trap("memory access out of bounds");
}
INLINE void memory_copy(const memory *to, const memory *from, u32 target, u32 source, u32 length) {
  memory_check(to, target, length);
  memory_check(from, source, length);
  memmove(to->base + target, from->base + source, length);
}
INLINE void memory_fill(const memory *m, u32 target, u32 value, u32 length) {
  memory_check(m, target, length);
  memset(m->base + target, (int)(value & 255), length);
}
INLINE void memory_init(const memory *m, u32 target, u32 source, u32 length, const u8 *data, u32 size) {
  if (UNLIKELY((u64)source + length > size)) trap("data segment access out of bounds");
  memory_check(m, target, length);
  memcpy(m->base + target, data + source, length);
}
#define ACCESS(T)                                                                                \
  INLINE T load_##T(const u8 *at) { T value; memcpy(&value, at, sizeof value); return value; }   \
  INLINE void store_##T(u8 *at, T value) { memcpy(at, &value, sizeof value); }
ACCESS(u8) ACCESS(s8) ACCESS(u16) ACCESS(s16) ACCESS(u32) ACCESS(s32) ACCESS(u64) ACCESS(f32) ACCESS(f64)

/* Numbers */
#define REINTERPRET(TO, FROM, T, F) \
  INLINE T TO##_reinterpret_##FROM(F from) { T to; memcpy(&to, &from, sizeof to); return to; }
REINTERPRET(i32, f32, u32, f32)
REINTERPRET(f32, i32, f32, u32)
REINTERPRET(i64, f64, u64, f64)
REINTERPRET(f64, i64, f64, u64)
INLINE u32 i32_clz(u32 x) { return x ? (u32)__builtin_clz(x) : 32; }
INLINE u32 i32_ctz(u32 x) { return x ? (u32)__builtin_ctz(x) : 32; }
INLINE u32 i32_popcnt(u32 x) { return (u32)__builtin_popcount(x); }
INLINE u64 i64_clz(u64 x) { return x ? (u64)__builtin_clzll(x) : 64; }
INLINE u64 i64_ctz(u64 x) { return x ? (u64)__builtin_ctzll(x) : 64; }
INLINE u64 i64_popcnt(u64 x) { return (u64)__builtin_popcountll(x); }
#define INTEGER(T, U, S, BITS)                                                                    \
  INLINE U T##_rotl(U x, U n) { n &= BITS - 1; return n ? x << n | x >> (BITS - n) : x; }         \
  INLINE U T##_rotr(U x, U n) { n &= BITS - 1; return n ? x >> n | x << (BITS - n) : x; }         \
  INLINE U T##_div_u(U a, U b) { if (UNLIKELY(!b)) trap("integer divide by zero"); return a / b; } \
  INLINE U T##_rem_u(U a, U b) { if (UNLIKELY(!b)) trap("integer divide by zero"); return a % b; } \
  INLINE U T##_div_s(U a, U b) {                                                                  \
    if (UNLIKELY(!b)) trap("integer divide by zero");                                             \
    if (UNLIKELY(b == (U)-1 && a == (U)1 << (BITS - 1))) trap("integer overflow");                \
    return (U)((S)a / (S)b);                                                                      \
  }                                                                                               \
  INLINE U T##_rem_s(U a, U b) {                                                                  \
    if (UNLIKELY(!b)) trap("integer divide by zero");                                             \
    return b == (U)-1 ? 0 : (U)((S)a % (S)b);                                                     \
  }
INTEGER(i32, u32, s32, 32)
INTEGER(i64, u64, s64, 64)
#define MIN_MAX(T, BITS_OF, OF_BITS)                                                              \
  INLINE T T##_min(T a, T b) {                                                                    \
    if (UNLIKELY(a != a || b != b)) return a + b;                                                 \
    return a == b ? OF_BITS(BITS_OF(a) | BITS_OF(b)) : a < b ? a : b;                             \
  }                                                                                               \
  INLINE T T##_max(T a, T b) {                                                                    \
    if (UNLIKELY(a != a || b != b)) return a + b;                                                 \
    return a == b ? OF_BITS(BITS_OF(a) & BITS_OF(b)) : a > b ? a : b;                             \
  }
MIN_MAX(f32, i32_reinterpret_f32, f32_reinterpret_i32)
MIN_MAX(f64, i64_reinterpret_f64, f64_reinterpret_i64)
/* INSIDE holds exactly for the numbers whose integer part fits. */
#define TRUNCATE(T, SIGN, F, U, S, INSIDE, LEAST, MOST)                                            \
  INLINE U T##_trunc_##F##_##SIGN(F x) {                                                          \
    if (UNLIKELY(!(INSIDE))) trap(x != x ? "invalid conversion to integer" : "integer overflow"); \
    return (U)(S)x;                                                                               \
  }                                                                                               \
  INLINE U T##_trunc_sat_##F##_##SIGN(F x) {                                                      \
    return UNLIKELY(!(INSIDE)) ? (x != x ? 0 : x < 0 ? (U)LEAST : (U)MOST) : (U)(S)x;             \
  }
TRUNCATE(i32, s, f32, u32, s32, x >= -2147483648.0f && x < 2147483648.0f, INT32_MIN, INT32_MAX)
TRUNCATE(i32, u, f32, u32, u32, x > -1.0f && x < 4294967296.0f, 0, UINT32_MAX)
TRUNCATE(i32, s, f64, u32, s32, x > -2147483649.0 && x < 2147483648.0, INT32_MIN, INT32_MAX)
TRUNCATE(i32, u, f64, u32, u32, x > -1.0 && x < 4294967296.0, 0, UINT32_MAX)
TRUNCATE(i64, s, f32, u64, s64, x >= -9223372036854775808.0f && x < 9223372036854775808.0f, INT64_MIN, INT64_MAX)
TRUNCATE(i64, u, f32, u64, u64, x > -1.0f && x < 18446744073709551616.0f, 0, UINT64_MAX)
TRUNCATE(i64, s, f64, u64, s64, x >= -9223372036854775808.0 && x < 9223372036854775808.0, INT64_MIN, INT64_MAX)
TRUNCATE(i64, u, f64, u64, u64, x > -1.0 && x < 18446744073709551616.0, 0, UINT64_MAX)

/* Faults: the address tells an access outside a memory from an exhausted stack. */
static memory *all_memories[];
static const u32 memory_count;
static u8 fault_stack[65536];
static u8 *stack_top;
static void on_fault(int number, siginfo_t *info, void *context) {
  (void)context;
  u8 *at = info->si_addr;
  for (u32 i = 0; i < memory_count; i++)
    if (at >= all_memories[i]->base && at < all_memories[i]->base + RESERVED) trap("memory access out of bounds");
  struct rlimit limit;
  if (getrlimit(RLIMIT_STACK, &limit) == 0 && at < stack_top && at > stack_top - limit.rlim_cur - PAGE)
    trap("call stack exhausted");
  signal(number, SIG_DFL);
  raise(number);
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
}
`;
