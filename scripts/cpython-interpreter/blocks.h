// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
#pragma once
#include "tree.h"

int js2_append_block(struct inode *file, const uint8_t *in, uint32_t bytes);
void js2_shrink_blocks(struct inode *file, uint64_t size);
void js2_read_blocks(const struct blocks *blocks, uint64_t offset, uint8_t *out, uint32_t bytes);
