// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The prefix stays contiguous for packaged files, compiled bytecode and ordinary sequential writes.
// The first distant write fixes the prefix length until all sparse pages have been truncated.
#include "storage.h"
#include "mappings.h"
#include "files.h"

#include <errno.h>
#include <stdlib.h>
#include <string.h>

enum { PAGE_BYTES = 4096 };

struct page {
  uint64_t start;
  uint8_t bytes[PAGE_BYTES];
};

struct page_index {
  uint32_t count, capacity;
  struct page *items[];
};

/** First page containing or following offset. The index covers only allocated pages. */
static uint32_t locate(const struct page_index *index, uint64_t offset) {
  uint32_t low = 0, high = index ? index->count : 0;
  while (low < high) {
    uint32_t mid = low + (high - low) / 2;
    if (index->items[mid]->start + PAGE_BYTES <= offset) low = mid + 1;
    else high = mid;
  }
  return low;
}

static void shrink_pages(struct inode *file, uint64_t size) {
  struct page_index *index = file->pages;
  uint32_t keep = locate(index, size);
  if (keep < index->count && index->items[keep]->start < size) {
    struct page *page = index->items[keep++];
    uint32_t bytes = size - page->start;
    memset(page->bytes + bytes, 0, PAGE_BYTES - bytes);
  }
  while (index->count > keep) free(index->items[--index->count]);
  if (!keep) {
    free(index);
    file->pages = NULL;
  }
}

void js2_truncate(struct inode *file, uint64_t size) {
  if (file->regions) js2_resize_mappings(file, size);
  if (size > file->size && file->size < file->capacity) {
    uint32_t end = size < file->capacity ? size : file->capacity;
    memset(file->data + file->size, 0, end - file->size);
  }
  if (size < file->size && file->pages) shrink_pages(file, size);
  file->size = size;
}

/** Reserve missing pages before changing the index so allocation failure leaves no partial writes. */
static int reserve_pages(struct inode *file, uint64_t offset, uint64_t end) {
  struct page_index *index = file->pages;
  uint64_t start = file->capacity;
  if (offset > start) start += (offset - start) / PAGE_BYTES * PAGE_BYTES;
  uint32_t span = (end - start + PAGE_BYTES - 1) / PAGE_BYTES;
  uint32_t first = locate(index, start);
  uint32_t after = locate(index, start + (uint64_t)span * PAGE_BYTES);
  uint32_t missing = span - (after - first);
  if (!missing) return 0;

  struct page **pending = malloc(missing * sizeof(*pending));
  if (!pending) return ENOMEM;
  uint32_t allocated = 0;
  for (; allocated < missing; allocated++) {
    pending[allocated] = calloc(1, sizeof(struct page));
    if (!pending[allocated]) goto failed;
  }
  uint32_t count = index ? index->count : 0;
  if (!index || count + missing > index->capacity) {
    uint32_t capacity = (count + missing) * 2;
    index = realloc(index, sizeof(*index) + capacity * sizeof(*index->items));
    if (!index) goto failed;
    file->pages = index;
    index->capacity = capacity;
  }
  // Make room once, then merge the existing pages with the holes in this range.
  struct page **items = index->items;
  memmove(items + first + missing, items + first, (count - first) * sizeof(*items));
  for (uint32_t i = first, old = first + missing; allocated; i++, start += PAGE_BYTES) {
    if (old < after + missing && items[old]->start == start) items[i] = items[old++];
    else {
      items[i] = pending[--allocated];
      items[i]->start = start;
    }
  }
  index->count = count + missing;
  free(pending);
  return 0;

failed:
  while (allocated) free(pending[--allocated]);
  free(pending);
  return ENOMEM;
}

int js2_reserve_write(struct inode *file, uint64_t offset, uint32_t bytes) {
  if (!bytes) return 0;
  uint64_t end = offset + bytes;
  // ftruncate can extend the logical size without allocating anything. A sequential
  // writer can still grow the contiguous prefix until a distant page is allocated.
  uint64_t prefix = file->size < file->capacity ? file->size : file->capacity;
  if (end > file->capacity && !file->pages && offset <= prefix + PAGE_BYTES && end <= UINT32_MAX / 2) {
    uint32_t capacity = end + end / 2;
    uint8_t *data = realloc(file->data, capacity);
    if (!data) return ENOMEM;
    if (file->size > file->capacity) {
      uint32_t visible = file->size < capacity ? file->size : capacity;
      memset(data + file->capacity, 0, visible - file->capacity);
    }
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
  struct page_index *index = file->pages;
  uint32_t done = 0;
  while (done < bytes) {
    uint32_t chunk = bytes - done;
    uint8_t *data = mapped && file->regions ? js2_mapped_bytes(file, offset, &chunk, in != NULL) : NULL;
    uint64_t available = chunk;
    if (!data && offset < file->capacity) {
      data = file->data + offset;
      available = file->capacity - offset;
    } else if (!data) {
      uint32_t i = locate(index, offset);
      struct page *page = index && i < index->count ? index->items[i] : NULL;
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
