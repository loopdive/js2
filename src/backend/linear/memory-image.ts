// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The memory a module starts with, while the compiler writes it.

import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";

export const PAGE_SIZE = 1 << 16;
/** More zeros than another segment's header has bytes. */
const SPLITTING_ZEROS = 64;

export const pagesOf = (bytes: number): number => Math.ceil(bytes / PAGE_SIZE);

/** `view`, or a larger copy of it that has room for `bytes`. */
export function withRoom(view: DataView<ArrayBuffer>, bytes: number): DataView<ArrayBuffer> {
  if (bytes <= view.byteLength) return view;
  const grown = new Uint8Array(Math.max(bytes, view.byteLength * 2));
  grown.set(new Uint8Array(view.buffer));
  return new DataView(grown.buffer);
}

/** The bytes from `start` on that are not zero, as memory is already. */
export function nonZeroSegments(image: Uint8Array, start: number): PhysicalModuleStorage["dataSegments"] {
  const segments: { offset: number; bytes: Uint8Array }[] = [];
  let offset = start;
  let end = start;
  const close = (): void => {
    if (end > offset) segments.push({ offset, bytes: image.subarray(offset, end) });
  };
  for (let at = start; at < image.length; at++) {
    if (image[at] === 0) continue;
    if (at - end >= SPLITTING_ZEROS) {
      close();
      offset = at;
    }
    end = at + 1;
  }
  close();
  return segments;
}
