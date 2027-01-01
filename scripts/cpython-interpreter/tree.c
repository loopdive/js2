// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The files in the memory of the module, by name. */
#include "tree.h"
#include "storage.h"

#include <stdlib.h>
#include <string.h>

struct file **js2_files;
uint32_t js2_file_count;
static uint32_t capacity;

static int compare(const struct file *file, const char *name, uint32_t length) {
  int order = memcmp(file->name, name, file->length < length ? file->length : length);
  return order ? order : file->length < length ? -1 : file->length > length;
}

uint32_t js2_place_of(const char *name, uint32_t length) {
  uint32_t low = 0, high = js2_file_count;
  while (low < high) {
    uint32_t middle = (low + high) / 2;
    if (compare(js2_files[middle], name, length) < 0) low = middle + 1;
    else high = middle;
  }
  return low;
}

struct file *js2_find_file(const char *name, uint32_t length) {
  uint32_t place = js2_place_of(name, length);
  return place < js2_file_count && !compare(js2_files[place], name, length) ? js2_files[place] : NULL;
}

bool js2_starts_with(uint32_t place, const char *name, uint32_t length) {
  return place < js2_file_count && js2_files[place]->length >= length && !memcmp(js2_files[place]->name, name, length);
}

static void insert(struct file *file) {
  if (js2_file_count == capacity) {
    capacity = capacity ? capacity * 2 : 1024;
    js2_files = realloc(js2_files, capacity * sizeof(*js2_files));
  }
  uint32_t place = js2_place_of(file->name, file->length);
  memmove(js2_files + place + 1, js2_files + place, (js2_file_count++ - place) * sizeof(*js2_files));
  js2_files[place] = file;
}

static void take_out(uint32_t place) {
  memmove(js2_files + place, js2_files + place + 1, (--js2_file_count - place) * sizeof(*js2_files));
}

struct file *js2_new_file(const char *name, uint32_t length) {
  static uint64_t last_number;
  struct inode *inode = calloc(1, sizeof(*inode));
  inode->number = ++last_number;
  inode->mode = length && name[length - 1] == '/' ? 0777 : 0666;
  return js2_link_file(name, length, inode);
}

struct file *js2_link_file(const char *name, uint32_t length, struct inode *inode) {
  struct file *file = calloc(1, sizeof(*file));
  file->name = strndup(name, length);
  file->length = length;
  file->inode = inode;
  inode->links++;
  inode->entries++;
  insert(file);
  return file;
}

void js2_release_file(struct file *file) {
  if (!file->removed || file->opened) return;
  if (!--file->inode->entries) {
    js2_truncate(file->inode, 0);
    js2_free_xattrs(file->inode);
    free(file->inode->data);
    free(file->inode);
  }
  free(file->name);
  free(file);
}

void js2_remove_file(struct file *file) {
  take_out(js2_place_of(file->name, file->length));
  file->inode->links--;
  file->removed = true;
  js2_release_file(file);
}

void js2_rename(const char *from, uint32_t from_length, const char *to, uint32_t to_length) {
  struct file *moved[js2_file_count];
  uint32_t count = 0;
  for (uint32_t place = js2_place_of(from, from_length); js2_starts_with(place, from, from_length);) {
    struct file *file = js2_files[place];
    // Beside the file `a` lies `ab`, but in the folder `a/` all starts so.
    if (from[from_length - 1] != '/' && file->length != from_length) break;
    take_out(place);
    moved[count++] = file;
  }
  for (uint32_t i = 0; i < count; i++) {
    struct file *file = moved[i];
    uint32_t rest = file->length - from_length;
    char *name = malloc(to_length + rest + 1);
    memcpy(name, to, to_length);
    memcpy(name + to_length, file->name + from_length, rest + 1);
    free(file->name);
    file->name = name;
    file->length = to_length + rest;
    insert(file);
  }
}
