// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Back the original CPython mmap module with guest memory. A shared region takes the place of
// the corresponding range in the inode until its last view closes. No OS address is exposed.
#define _GNU_SOURCE 1
#include "streams.h"
#include "mappings.h"

#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

#include "files.h"
#include "storage.h"

struct region {
  struct region *next;
  struct inode *inode;
  uint64_t offset;
  size_t size;
  uint8_t *bytes;
  uint32_t views;
  bool dirty;
};

struct mapping {
  struct mapping *next;
  uint8_t *bytes;
  size_t size;
  struct region *shared; // NULL for anonymous and private memory
  struct file *entry; // held open even with trackfd=False
  uint64_t offset;
};

static struct mapping *mappings;

uint8_t *js2_mapped_bytes(struct inode *file, uint64_t offset, uint32_t *length, bool writing) {
  for (struct region *r = file->regions; r; r = r->next) {
    if (offset >= r->offset + r->size) continue;
    if (offset < r->offset) {
      if (*length > r->offset - offset) *length = r->offset - offset;
      break;
    }
    const size_t within = offset - r->offset;
    if (*length > r->size - within) *length = r->size - within;
    if (writing) r->dirty = true;
    return r->bytes + within;
  }
  return NULL;
}

void js2_resize_mappings(struct inode *file, uint64_t size) {
  const uint64_t from = size < file->size ? size : file->size;
  const uint64_t to = size > file->size ? size : file->size;
  struct region **link = &file->regions;
  while (*link) {
    struct region *r = *link;
    if (!r->views && size <= r->offset) {
      *link = r->next;
      free(r->bytes);
      free(r);
      continue;
    }
    link = &r->next;
    if (r->offset >= to) continue;
    const uint64_t start = from > r->offset ? from : r->offset;
    const uint64_t end = to < r->offset + r->size ? to : r->offset + r->size;
    if (end > start) memset(r->bytes + (start - r->offset), 0, end - start);
  }
}

/** memmove handles overlap within a chunk. Across a boundary consume the bytes
 * from the higher addresses first when a forward transfer would overwrite them. */
uint32_t js2_transfer_split(struct inode *file, uint64_t offset, uint32_t length, const void *buffer, bool writing) {
  for (struct region *r = file->regions; r; r = r->next) {
    uintptr_t within = (uintptr_t)buffer - (uintptr_t)r->bytes;
    if (within >= r->size || length > r->size - within) continue;
    uint64_t boundary = writing ? r->offset + r->size : r->offset;
    if (offset < boundary && offset + length > boundary) return boundary - offset;
    break;
  }
  return 0;
}

static uint8_t *allocate(size_t size) {
  void *memory;
  if (posix_memalign(&memory, sysconf(_SC_PAGESIZE), size)) return NULL;
  return memory;
}

static int fill(struct mapping *view, struct file *entry, uint64_t offset) {
  view->bytes = allocate(view->size);
  if (!view->bytes) return ENOMEM;
  if (entry) js2_read_bytes(entry->inode, offset, view->bytes, view->size);
  else memset(view->bytes, 0, view->size);
  return 0;
}

/** Contained views can alias the very same bytes. With no virtual memory we cannot relocate
 * an existing window to extend it while a memoryview may still hold its address. */
static int share(struct mapping *view, struct file *entry, uint64_t offset, bool write) {
  struct inode *file = entry->inode;
  struct region **slot = &file->regions;
  while (*slot && (*slot)->offset + (*slot)->size <= offset) slot = &(*slot)->next;
  struct region *r = *slot;
  if (r && r->offset < offset + view->size) {
    if (offset < r->offset || offset + view->size > r->offset + r->size) return EBUSY;
    view->bytes = r->bytes + (offset - r->offset);
  } else {
    r = calloc(1, sizeof(*r));
    if (!r) return ENOMEM;
    int error = fill(view, entry, offset);
    if (error) {
      free(r);
      return error;
    }
    *r = (struct region){.inode = file, .offset = offset, .size = view->size, .bytes = view->bytes, .next = *slot};
    *slot = r;
  }
  view->shared = r;
  r->views++;
  r->dirty |= write;
  return 0;
}

static void *failed(int error) {
  errno = error;
  return MAP_FAILED;
}

void *mmap(void *hint, size_t size, int prot, int flags, int fd, off_t offset) {
  JS2_DESCRIPTORS();
  if (!size || offset < 0 || offset % sysconf(_SC_PAGESIZE)) return failed(EINVAL);
  if ((flags & MAP_TYPE) != MAP_PRIVATE && (flags & MAP_TYPE) != MAP_SHARED) return failed(EINVAL);
  if (flags & (MAP_FIXED | MAP_FIXED_NOREPLACE)) return failed(ENOTSUP);
  if (prot & PROT_EXEC) return failed(EACCES); // linear memory is never executable
  bool write = (flags & MAP_SHARED) && (prot & PROT_WRITE);
  struct file *entry = NULL;
  if (!(flags & MAP_ANONYMOUS)) {
    int error = js2_mapping_file(fd, write, &entry);
    if (error) return failed(error);
    if ((uint64_t)offset + size > entry->inode->size) return failed(EINVAL);
  }
  struct mapping *view = calloc(1, sizeof(*view));
  if (!view) return failed(ENOMEM);
  view->size = size;
  int error = entry && (flags & MAP_SHARED) ? share(view, entry, offset, write) : fill(view, entry, offset);
  if (error) {
    free(view);
    return failed(error);
  }
  if (entry) entry->opened++;
  view->entry = entry;
  view->offset = offset;
  view->next = mappings;
  mappings = view;
  return view->bytes;
}

static int flush(struct region *r) {
  if (!r || !r->dirty) return 0;
  struct inode *file = r->inode;
  if (file->size <= r->offset) return 0;
  const size_t size = file->size - r->offset < r->size ? file->size - r->offset : r->size;
  int error = js2_write_back(file, r->offset, r->bytes, size);
  if (error) {
    errno = error;
    return -1;
  }
  return 0;
}

int msync(void *address, size_t size, int flags) {
  JS2_DESCRIPTORS();
  if ((uintptr_t)address % sysconf(_SC_PAGESIZE) == 0) {
    for (struct mapping *v = mappings; v; v = v->next) {
      uintptr_t start = (uintptr_t)address - (uintptr_t)v->bytes;
      if (start <= v->size && size <= v->size - start) return flush(v->shared);
    }
  }
  errno = EINVAL;
  return -1;
}

static struct mapping **find_mapping(void *address, size_t size) {
  struct mapping **slot = &mappings;
  while (*slot && ((*slot)->bytes != address || (*slot)->size != size)) slot = &(*slot)->next;
  return slot;
}

int munmap(void *address, size_t size) {
  JS2_DESCRIPTORS();
  struct mapping **slot = find_mapping(address, size);
  struct mapping *view = *slot;
  if (!view) {
    errno = EINVAL;
    return -1;
  }
  struct region *r = view->shared;
  if (!r) free(view->bytes);
  else if (!--r->views && !flush(r)) {
    struct region **link = &r->inode->regions;
    while (*link != r) link = &(*link)->next;
    *link = r->next;
    free(r->bytes);
    free(r);
  }
  // With no space to copy the bytes back, the region remains inode storage. It
  // has no open descriptor or view and is reclaimed by truncation or final unlink.
  if (view->entry) {
    view->entry->opened--;
    js2_release_file(view->entry);
  }
  *slot = view->next;
  free(view);
  return 0;
}

/** Only mmapmodule.c uses this in place of its pre-remap ftruncate. Check the descriptor
 * here but defer changing the file until we know the new window can be installed. */
int js2_check_resize(int fd, off_t size) {
  JS2_DESCRIPTORS();
  struct file *entry;
  int error = size < 0 ? EINVAL : js2_mapping_file(fd, true, &entry);
  if (!error) return 0;
  errno = error;
  return -1;
}

void *mremap(void *address, size_t old, size_t size, int flags, ...) {
  JS2_DESCRIPTORS();
  struct mapping *view = *find_mapping(address, old);
  if (!size || !view || flags != MREMAP_MAYMOVE) return failed(EINVAL);
  struct region *r = view->shared;
  if (r && (r->views != 1 || view->bytes != r->bytes || old != r->size)) return failed(EBUSY);
  if (r && r->next && r->offset + size > r->next->offset) return failed(EBUSY);
  uint8_t *bytes = allocate(size);
  if (!bytes) return failed(ENOMEM);
  memcpy(bytes, address, old < size ? old : size);
  if (size > old) {
    memset(bytes + old, 0, size - old);
    if (view->entry) {
      struct inode *file = view->entry->inode;
      const uint64_t start = view->offset + old;
      if (start < file->size) {
        size_t keep = file->size - start < size - old ? file->size - start : size - old;
        js2_read_bytes(file, start, bytes + old, keep);
      }
    }
  }
  if (view->entry) {
    struct inode *file = view->entry->inode;
    js2_truncate(file, view->offset + size);
    file->modified = file->changed = js2_now();
  }
  free(view->bytes);
  view->bytes = bytes;
  view->size = size;
  if (r) {
    r->bytes = bytes;
    r->size = size;
  }
  return bytes;
}
