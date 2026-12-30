// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The memory a module starts with, while the compiler writes it.

export { nonZeroSegments } from "../../wasm/physical/image-inputs.js";

export const PAGE_SIZE = 1 << 16;

export const pagesOf = (bytes: number): number => Math.ceil(bytes / PAGE_SIZE);

/** `view`, or a larger copy of it that has room for `bytes`. */
export function withRoom(view: DataView<ArrayBuffer>, bytes: number): DataView<ArrayBuffer> {
  if (bytes <= view.byteLength) return view;
  const grown = new Uint8Array(Math.max(bytes, view.byteLength * 2));
  grown.set(new Uint8Array(view.buffer));
  return new DataView(grown.buffer);
}
