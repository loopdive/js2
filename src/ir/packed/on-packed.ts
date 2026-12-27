// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrFunction } from "../core/nodes.js";
import { FixedParts } from "./fixed-parts.js";
import { PackedFunction } from "./packed-function.js";

/**
 * `fn` as `change` leaves it, which answers whether it changed anything. The same reference if not, and for a function
 * whose blocks are out of order: the packed form goes by their places and would hide that from the verifier.
 */
export function onPacked(
  fn: IrFunction,
  change: (packed: PackedFunction) => boolean,
  parts: FixedParts = new FixedParts(),
): IrFunction {
  if (fn.blocks.some(({ id }, place) => (id as number) !== place)) return fn;
  const packed = new PackedFunction(fn, parts);
  return change(packed) ? packed.unpacked() : fn;
}
