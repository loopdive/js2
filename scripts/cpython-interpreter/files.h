// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include <stdint.h>

struct output {
  uint8_t *data;
  uint32_t size, capacity;
};

/** What the program printed, and what it wrote to `sys.stderr`. */
extern struct output js2_outputs[2];
void js2_append(struct output *output, const void *data, uint32_t size);

/** Adds a file. `data` is NULL for the one that takes all that is written to it. */
void js2_add_file(const char *name, uint32_t length, const uint8_t *data, uint32_t size);
