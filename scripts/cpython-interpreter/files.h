// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include <stdbool.h>
#include <stdint.h>

struct output {
  uint8_t *data;
  uint32_t size, capacity;
};

/** What the program printed, and what it wrote to `sys.stderr`. */
extern struct output js2_outputs[2];
void js2_append(struct output *output, const void *data, uint32_t size);

/** The folders for temporary files and for bytecode, and `/dev/null`. */
void js2_add_folders(void);

/** Metadata the guest can set, including on /tmp itself. Return an errno on failure. */
struct inode;
int js2_path_metadata(int fd, const char *path, bool follow, struct inode **inode);
int js2_fd_metadata(int fd, struct inode **inode);

/** In nanoseconds since 1970. */
uint64_t js2_now(void);
