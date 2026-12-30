// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include "tree.h"

/** Callers check that the end offset fits in a signed 64-bit file position. */
void js2_truncate(struct inode *file, uint64_t size);
int js2_reserve_write(struct inode *file, uint64_t offset, uint32_t bytes);
/** Commit the last shared view to the ordinary storage underneath it. */
int js2_write_back(struct inode *file, uint64_t offset, const uint8_t *in, uint32_t bytes);
void js2_read_bytes(struct inode *file, uint64_t offset, uint8_t *out, uint32_t bytes);
void js2_write_bytes(struct inode *file, uint64_t offset, const uint8_t *in, uint32_t bytes);
