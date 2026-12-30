// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { BackendEmitter } from "../backend/emitter.js";
import type { IrLowerResolver } from "../backend/lower-contracts.js";
import type { IrFunction, IrInstr } from "../core/nodes.js";
import { emittedCount, placeEmitted } from "./instruction-positions.js";

/** (#9375) The proven schedule needs only the operand stack. A scalar
 * constant needs no carrier conversion on a write to its module slot. */
export function emitAdjacentStores<S>(
  fn: IrFunction,
  stores: readonly IrInstr[],
  resolver: IrLowerResolver,
  emitter: BackendEmitter<S>,
): S {
  const out = emitter.newSink();
  for (let i = 0; i < stores.length; i += 2) {
    const value = stores[i]!;
    const store = stores[i + 1]!;
    if (value.kind !== "const" || store.kind !== "global.set") throw new Error("invalid adjacent store schedule");
    const from = emittedCount(out);
    emitter.emitConst(value, fn.name, out);
    placeEmitted(out, from, value.site);
    emitter.emitGlobalSet(resolver.resolveGlobal(store.target), out);
    // As in nested emission, a store also supplies a missing operand position.
    placeEmitted(out, from, store.site);
  }
  const end = fn.blocks[0]!.terminator;
  const from = emittedCount(out);
  if (end.kind === "unreachable") emitter.emitUnreachable(out);
  else emitter.emitReturn(out, fn.properTail);
  placeEmitted(out, from, end.site);
  return out;
}
