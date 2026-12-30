// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include "tree.h"

int js2_mapping_file(int fd, bool shared_write, struct file **entry);

/** Stop a transfer at the next change of backing storage, whether entering or leaving a mapping. */
uint8_t *js2_mapped_bytes(struct inode *file, uint64_t offset, uint32_t *length, bool writing);
void js2_resize_mappings(struct inode *file, uint64_t size);
uint32_t js2_transfer_split(struct inode *file, uint64_t offset, uint32_t length, const void *buffer, bool writing);
