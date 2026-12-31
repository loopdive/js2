// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10741) `fd_read` and `fd_write` of WASI over the parts of the memory that their vectors name. */
import type { SystemCall } from "./child-streams.js";

/**
 * The call that moves bytes between a descriptor and these parts by `move`, which answers how many, or an error below 0.
 * The text of this function is also code of a child, so it uses nothing from outside.
 */
export function overVectors(
  memory: () => WebAssembly.Memory,
  move: (descriptor: number, parts: readonly Uint8Array[]) => number,
): SystemCall {
  const [FAULT, INVALID] = [21, 28];
  const MOST_VECTORS = 1024;
  return (descriptor, ...operands) => {
    const [vectors, count, size] = operands.map((one) => one >>> 0) as [number, number, number];
    const { buffer } = memory();
    if (count > MOST_VECTORS) return INVALID;
    if (vectors + 8 * count > buffer.byteLength || size + 4 > buffer.byteLength) return FAULT;
    const view = new DataView(buffer);
    const parts: Uint8Array[] = [];
    for (let at = vectors; at < vectors + 8 * count; at += 8) {
      const [from, length] = [view.getUint32(at, true), view.getUint32(at + 4, true)];
      if (from + length > buffer.byteLength) return FAULT;
      parts.push(new Uint8Array(buffer, from, length));
    }
    const moved = move(descriptor!, parts);
    if (moved < 0) return -moved;
    view.setUint32(size, moved, true);
    return 0;
  };
}
