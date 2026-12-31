// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `malloc`: free blocks are a ring in the order of their addresses, and neighbours become one (Kernighan and Ritchie). */
export const MEMORY = String.raw`
typedef struct __block { struct __block *next; size_t units; double alignment; } __block;
static __block __first_block;
static __block *__free_blocks;
#define __PAGE 65536ul

void free(void *address) {
  if (address == NULL) return;
  __block *block = (__block *)address - 1;
  __block *before = __free_blocks;
  while (!(block > before && block < before->next)) {
    if (before >= before->next && (block > before || block < before->next)) break;
    before = before->next;
  }
  if (block + block->units == before->next) {
    block->units += before->next->units;
    block->next = before->next->next;
  } else block->next = before->next;
  if (before + before->units == block) {
    before->units += block->units;
    before->next = block->next;
  } else before->next = block;
  __free_blocks = before;
}

static int __more_memory(size_t units) {
  size_t pages = units / (__PAGE / sizeof(__block)) + 1;
  size_t start = __builtin_memory_grow(pages);
  if (start == SIZE_MAX) return 0;
  __block *block = (__block *)(start * __PAGE);
  block->units = pages * (__PAGE / sizeof(__block));
  free(block + 1);
  return 1;
}

void *malloc(size_t size) {
  if (size > SIZE_MAX - 2 * sizeof(__block)) return NULL;
  size_t units = (size + sizeof(__block) - 1) / sizeof(__block) + 1;
  if (__free_blocks == NULL) {
    __first_block.next = &__first_block;
    __free_blocks = &__first_block;
  }
  __block *before = __free_blocks;
  for (__block *block = before->next;; before = block, block = block->next) {
    if (block->units >= units) {
      if (block->units == units) before->next = block->next;
      else {
        block->units -= units;
        block += block->units;
        block->units = units;
      }
      __free_blocks = before;
      return block + 1;
    }
    if (block == __free_blocks) {
      if (!__more_memory(units)) return NULL;
      block = __free_blocks;
    }
  }
}

void *calloc(size_t count, size_t size) {
  if (size != 0 && count > SIZE_MAX / size) return NULL;
  void *address = malloc(count * size);
  if (address != NULL) memset(address, 0, count * size);
  return address;
}

void *realloc(void *address, size_t size) {
  if (address == NULL) return malloc(size);
  size_t old = (((__block *)address - 1)->units - 1) * sizeof(__block);
  if (old >= size) return address;
  void *moved = malloc(size);
  if (moved == NULL) return NULL;
  memcpy(moved, address, old);
  free(address);
  return moved;
}

void *memcpy(void *to, const void *from, size_t size) { __builtin_memory_copy(to, from, size); return to; }
void *memmove(void *to, const void *from, size_t size) { __builtin_memory_copy(to, from, size); return to; }
void *memset(void *to, int byte, size_t size) { __builtin_memory_fill(to, byte, size); return to; }
int memcmp(const void *a, const void *b, size_t size) {
  const unsigned char *left = a, *right = b;
  for (size_t i = 0; i < size; i++) if (left[i] != right[i]) return left[i] - right[i];
  return 0;
}
void *memchr(const void *from, int byte, size_t size) {
  const unsigned char *bytes = from;
  for (size_t i = 0; i < size; i++) if (bytes[i] == (unsigned char)byte) return (void *)(bytes + i);
  return NULL;
}
`;
