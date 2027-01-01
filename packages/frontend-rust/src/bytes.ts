// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Copies and fills of memory whose size is known. */
import type { MemoryAccess } from "@loopdive/js2-core/ir/core/memory-access.js";
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { Numbers } from "./numbers.js";

/** Up to this many bytes, loads and stores are faster than the instruction that copies any number of them. */
const LARGEST_IN_PARTS = 64;
const PARTS: readonly (readonly [size: number, access: MemoryAccess])[] = [
  [8, "int64"],
  [4, "int32"],
  [2, "uint16"],
  [1, "uint8"],
];

export function copyBytes(numbers: Numbers, to: IrValueId, from: IrValueId, size: number): void {
  const { builder } = numbers;
  if (size > LARGEST_IN_PARTS) {
    builder.emitMemoryBulk("copy", to, from, numbers.word(size));
    return;
  }
  let offset = 0;
  for (const [bytes, access] of PARTS)
    for (; size - offset >= bytes; offset += bytes)
      builder.emitMemoryStore(access, to, builder.emitMemoryLoad(access, from, offset), offset);
}
