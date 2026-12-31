// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Prove whether a resize still has an exported view. The evaluator's undo
 * log retains old values, so JS reachability cannot tell us this. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { ByteArray } from "./buffers.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { rootsOf } from "./references.js";
import type { Stored } from "./values.js";

export function checkResize(run: Evaluator, array: ByteArray, at: Node): void {
  if (array.pins) raise("BufferError", "Existing exports of data: object cannot be re-sized", at);
  if (!array.exports.size) return;
  const refs = rootsOf(run);
  const exportsArray = (v: Stored) => v.kind === "memoryview" && v.source === array && !v.state.has("released");
  if (refs.reaches(exportsArray)) raise("BufferError", "Existing exports of data: object cannot be re-sized", at);
  // A pending operand may belong to a surrounding call or a loop. A
  // detached, mutated container could still be held by a reference cycle.
  for (const v of run.operands ?? []) refs.keep(v);
  let since = run.heap.mark().writes;
  for (const marker of array.exports.values()) {
    if (marker.kind !== "int") refuse("cannot determine buffer exports after a branch", at);
    since = Math.min(since, marker.value);
  }
  for (const owner of run.heap.containers(since)) refs.cells(owner);
  if (refs.reaches(exportsArray) || refs.uncertain)
    refuse("resizing a bytearray with possibly active memoryviews is not supported", at);
  // No Python owner remains. Undo a speculative resize together with this
  // bookkeeping. Never mark the view itself as explicitly released.
  for (const key of array.exports.keys()) run.heap.delete(array.exports, key, false);
}
