// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include <stdbool.h>
#include <stdint.h>

/** All names for a file share these fields. An unlinked name can still have open descriptors. */
struct inode {
  uint8_t *data;
  uint32_t capacity; // contiguous bytes at the beginning of the file
  uint64_t size;     // logical length, including holes
  struct page_index *pages;
  struct blocks *blocks;
  struct region *regions; // shared ranges of the live mmap views, ordered by offset
  struct guest_pipe *channel; // only while this FIFO has open descriptions
  struct js2_xattr *attributes;
  uint64_t number, accessed, modified, changed;
  uint32_t links;   // names in the directory table
  uint32_t entries; // also counts removed entries held open
  int16_t holders;  // flock readers or -1 for a writer
  uint16_t mode;    // permission bits, shared by hard links
  bool fifo;
  bool symlink;     // data holds the target as written, relative to each link's parent
};

/** One directory entry. A folder has a trailing slash. Implicit package folders have no entry. */
struct file {
  char *name; // without the first slash
  uint32_t length;
  struct inode *inode;
  uint32_t opened;
  bool removed;
};

/** By name, so the files of a folder lie together. */
extern struct file **js2_files;
extern uint32_t js2_file_count;

/** The place of the first file whose name is not before this one. */
uint32_t js2_place_of(const char *name, uint32_t length);
struct file *js2_find_file(const char *name, uint32_t length);
/** Whether the name at a place starts so. */
bool js2_starts_with(uint32_t place, const char *name, uint32_t length);

struct file *js2_new_file(const char *name, uint32_t length);
struct file *js2_link_file(const char *name, uint32_t length, struct inode *inode);
/** The file goes once nothing has it open. */
void js2_remove_file(struct file *file);
void js2_release_file(struct file *file);
void js2_free_xattrs(struct inode *inode);
/** Gives a file or a folder with all in it a new name, which is free. */
void js2_rename(const char *from, uint32_t from_length, const char *to, uint32_t to_length);
