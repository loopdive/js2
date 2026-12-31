// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Large appends keep immutable bytes. The sparse pages above them hold
// subsequent edits. Headers and short writes need no entry in this index.
#include "blocks.h"

#include <errno.h>
#include <stdlib.h>
#include <string.h>

struct contents {
  uint32_t length;
  uint8_t bytes[];
};

struct extent {
  uint64_t start, end;
  struct contents *data;
};

struct blocks {
  uint32_t count, capacity;
  struct extent entries[];
};

// Only the preceding extent can share a buffer. The index is append-only
// and truncation removes entries from the end, so the first owns the bytes.
static struct contents *last(const struct blocks *blocks) {
  return blocks && blocks->count ? blocks->entries[blocks->count - 1].data : NULL;
}

int js2_append_block(struct inode *file, const uint8_t *in, uint32_t bytes) {
  struct blocks *blocks = file->blocks;
  struct contents *data = last(blocks);
  bool reuse = data && data->length == bytes && !memcmp(data->bytes, in, bytes);
  if (!reuse) {
    data = malloc(sizeof(*data) + bytes);
    if (!data) return ENOMEM;
    data->length = bytes;
    memcpy(data->bytes, in, bytes);
  }
  if (!blocks || blocks->count == blocks->capacity) {
    uint32_t capacity = blocks ? blocks->capacity * 2 : 8;
    if (capacity > (SIZE_MAX - sizeof(*blocks)) / sizeof(struct extent)) goto failed;
    uint32_t count = blocks ? blocks->count : 0;
    struct blocks *next = realloc(blocks, sizeof(*blocks) + capacity * sizeof(struct extent));
    if (!next) goto failed;
    next->count = count;
    file->blocks = blocks = next;
    blocks->capacity = capacity;
  }
  blocks->entries[blocks->count++] = (struct extent){file->size, file->size + bytes, data};
  return 0;

failed:
  if (!reuse) free(data);
  return ENOMEM;
}

void js2_shrink_blocks(struct inode *file, uint64_t size) {
  struct blocks *blocks = file->blocks;
  while (blocks->count) {
    struct extent *tail = &blocks->entries[blocks->count - 1];
    if (tail->start < size) {
      if (tail->end > size) tail->end = size;
      return;
    }
    --blocks->count;
    if (tail->data != last(blocks)) free(tail->data);
  }
  free(blocks);
  file->blocks = NULL;
}

// Fill an unmodified range, including any holes between appends. Also
// used to give a page its old contents before a partial overwrite.
void js2_read_blocks(const struct blocks *blocks, uint64_t offset, uint8_t *out, uint32_t bytes) {
  uint32_t low = 0, high = blocks->count;
  while (low < high) {
    uint32_t mid = low + (high - low) / 2;
    if (blocks->entries[mid].end <= offset) low = mid + 1;
    else high = mid;
  }
  while (bytes && low < blocks->count) {
    const struct extent *block = &blocks->entries[low];
    bool hole = offset < block->start;
    uint64_t available = (hole ? block->start : block->end) - offset;
    uint32_t chunk = available < bytes ? available : bytes;
    if (hole) memset(out, 0, chunk);
    else {
      memcpy(out, block->data->bytes + (offset - block->start), chunk);
      ++low;
    }
    offset += chunk;
    out += chunk;
    bytes -= chunk;
  }
  if (bytes) memset(out, 0, bytes);
}
