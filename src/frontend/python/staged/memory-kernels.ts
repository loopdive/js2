// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The memory that the libraries keep their arrays in, for `_kernels`. */
export const MEMORY_KERNELS = String.raw`
#include <stdint.h>
#include <string.h>

/* The memory of the arrays: what is allocated last is given back first. */
#define PAGE 65536ul
static char *next;
static char *end;

static void reserve(size_t size) {
  if (size > (size_t)(end - next)) {
    size_t pages = (size - (end - next) + PAGE - 1) / PAGE;
    size_t first = __builtin_memory_grow(pages);
    if (first == SIZE_MAX) *(int *)(SIZE_MAX - 3) = 0; /* No memory has that address. */
    if (end == NULL) next = (char *)(first * PAGE);
    end = (char *)((first + pages) * PAGE);
  }
}
void *kernel_allocate(int count) {
  reserve((size_t)count * 4);
  char *made = next;
  next += count * 4;
  return made;
}
void *kernel_mark(void) {
  reserve(0);
  return next;
}
void kernel_reset(void *to) { next = to; }
void kernel_move(void *to, const void *from, int count) { memmove(to, from, count * 4); }

float kernel_load(const float *from) { return *from; }
int kernel_byte(const char *from) { return *from; }
int kernel_load_int(const int *from) { return *from; }
void kernel_store(float *to, float value) { *to = value; }
void kernel_store_int(int *to, int value) { *to = value; }
`;
