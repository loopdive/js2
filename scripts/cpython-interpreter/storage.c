// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The prefix stays contiguous for packaged files, compiled bytecode and ordinary sequential writes.
// A hole beyond that buffer freezes its capacity until the file is truncated back into the prefix.
#include "storage.h"
#include "mappings.h"
#include "files.h"

#include <errno.h>
#include <stdlib.h>
#include <string.h>

enum { PAGE_BYTES = 4096 };

struct page {
  uint64_t start;
  struct page *next;
  uint8_t bytes[PAGE_BYTES];
};

static void discard_after(struct page **slot) {
  while (*slot) {
    struct page *old = *slot;
    *slot = old->next;
    free(old);
  }
}

void js2_truncate(struct inode *file, uint64_t size) {
  if (file->regions) js2_resize_mappings(file, size);
  if (size > file->size && file->size < file->capacity) {
    uint32_t end = size < file->capacity ? size : file->capacity;
    memset(file->data + file->size, 0, end - file->size);
  }
  if (size < file->size) {
    struct page **slot = &file->pages;
    while (*slot && (*slot)->start < size) {
      struct page *page = *slot;
      if (size - page->start < PAGE_BYTES) {
        uint32_t keep = size - page->start;
        memset(page->bytes + keep, 0, PAGE_BYTES - keep);
      }
      slot = &page->next;
    }
    discard_after(slot);
  }
  file->size = size;
}

/** Keep new pages separate until the entire range is reserved. A failed allocation must not
 * leave pages attached to a prefix that can still grow, or consume memory on retries. */
static int reserve_pages(struct inode *file, uint64_t offset, uint64_t end) {
  uint64_t start = file->capacity;
  if (offset > start) start += (offset - start) / PAGE_BYTES * PAGE_BYTES;
  struct page **slot = &file->pages;
  while (*slot && (*slot)->start < start) slot = &(*slot)->next;
  struct page *existing = *slot, *pending = NULL, **tail = &pending;
  for (; start < end; start += PAGE_BYTES) {
    if (existing && existing->start == start) {
      existing = existing->next;
      continue;
    }
    struct page *page = calloc(1, sizeof(*page));
    if (!page) {
      discard_after(&pending);
      return ENOMEM;
    }
    page->start = start;
    *tail = page;
    tail = &page->next;
  }
  while (pending) {
    struct page *page = pending;
    pending = page->next;
    while (*slot && (*slot)->start < page->start) slot = &(*slot)->next;
    page->next = *slot;
    *slot = page;
    slot = &page->next;
  }
  return 0;
}

int js2_reserve_write(struct inode *file, uint64_t offset, uint32_t bytes) {
  if (!bytes) return 0;
  uint64_t end = offset + bytes;
  if (end > file->capacity && file->size <= file->capacity && offset <= file->size + PAGE_BYTES &&
      end <= UINT32_MAX / 2) {
    uint32_t capacity = end + end / 2;
    uint8_t *data = realloc(file->data, capacity);
    if (!data) return ENOMEM;
    file->data = data;
    file->capacity = capacity;
  }
  if (end > file->capacity) {
    int error = reserve_pages(file, offset, end);
    if (error) return error;
  }
  if (end > file->size) js2_truncate(file, end);
  return 0;
}

/** A missing page reads as zeros. Writes have already reserved every affected page. */
static void transfer(struct inode *file, uint64_t offset, uint8_t *out, const uint8_t *in, uint32_t bytes, bool mapped) {
  struct page *page = file->pages;
  uint32_t done = 0;
  while (done < bytes) {
    uint32_t chunk = bytes - done;
    uint8_t *data = mapped && file->regions ? js2_mapped_bytes(file, offset, &chunk, in != NULL) : NULL;
    uint64_t available = chunk;
    if (!data && offset < file->capacity) {
      data = file->data + offset;
      available = file->capacity - offset;
    } else if (!data) {
      while (page && page->start + PAGE_BYTES <= offset) page = page->next;
      if (page && page->start <= offset) {
        data = page->bytes + (offset - page->start);
        available = page->start + PAGE_BYTES - offset;
      } else available = page ? page->start - offset : bytes - done;
    }
    if (available < chunk) chunk = available;
    // A caller can pass a memoryview into the same mapped range.
    if (in) memmove(data, in + done, chunk);
    else if (data) memmove(out + done, data, chunk);
    else memset(out + done, 0, chunk);
    offset += chunk;
    done += chunk;
  }
}

void js2_read_bytes(struct inode *file, uint64_t offset, uint8_t *out, uint32_t bytes) {
  uint32_t split = file->regions ? js2_transfer_split(file, offset, bytes, out, false) : 0;
  transfer(file, offset + split, out + split, NULL, bytes - split, true);
  if (split) transfer(file, offset, out, NULL, split, true);
}

void js2_write_bytes(struct inode *file, uint64_t offset, const uint8_t *in, uint32_t bytes) {
  uint32_t split = file->regions ? js2_transfer_split(file, offset, bytes, in, true) : 0;
  transfer(file, offset + split, NULL, in + split, bytes - split, true);
  if (split) transfer(file, offset, NULL, in, split, true);
}

/** A writable exported view can change without a call into the filesystem. Only
 * persist changed pages. Merely opening a view must not alter mtime or fill holes. */
int js2_write_back(struct inode *file, uint64_t offset, const uint8_t *in, uint32_t bytes) {
  uint8_t before[PAGE_BYTES];
  bool changed = false;
  while (bytes) {
    uint32_t chunk = bytes < PAGE_BYTES ? bytes : PAGE_BYTES;
    transfer(file, offset, before, NULL, chunk, false);
    if (memcmp(before, in, chunk)) {
      int error = js2_reserve_write(file, offset, chunk);
      if (error) return error;
      transfer(file, offset, NULL, in, chunk, false);
      changed = true;
    }
    offset += chunk;
    in += chunk;
    bytes -= chunk;
  }
  if (changed) file->modified = file->changed = js2_now();
  return 0;
}
