// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <wasi/api.h>

// Preview 1 has no FIFO file type. Preserve the pipe device through wasi-libc's fstat.
enum { JS2_PIPE_DEVICE = 3, JS2_SOCKET_DEVICE = 4 };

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
int js2_make_fifo(int fd, const char *path, uint16_t mode);
int js2_path_metadata(int fd, const char *path, bool follow, struct inode **inode);
int js2_fd_metadata(int fd, struct inode **inode);
int js2_metadata_at(int fd, const char *path, bool follow, struct inode **inode);

/** Borrowed until the descriptor lock is released. Duplicates share the file position. */
struct js2_range {
  struct inode *inode;
  uint64_t *position;
};
int js2_range_for(int fd, bool writing, struct js2_range *result);

bool js2_is_stream(__wasi_fd_t fd);
bool js2_stream_event(const __wasi_subscription_t *request, __wasi_event_t *event, uint64_t version);

/** In nanoseconds since 1970. */
uint64_t js2_now(void);
