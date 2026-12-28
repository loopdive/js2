// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include <stdbool.h>
#include <stdint.h>

/** A file, or a folder that the program made: its name ends in a slash. A folder of the compiler's files has no entry. */
struct file { // the first four are read by `instance.ts`
  char *name; // without the first slash
  uint32_t length;
  uint8_t *data;
  uint32_t size, capacity;
  uint64_t changed;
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
/** The file goes once nothing has it open. */
void js2_remove_file(struct file *file);
void js2_release_file(struct file *file);
/** Gives a file or a folder with all in it a new name, which is free. */
void js2_rename(const char *from, uint32_t from_length, const char *to, uint32_t to_length);
