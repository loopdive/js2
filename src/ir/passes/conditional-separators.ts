// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  guardedStringInput,
  immutableConcat,
  intrinsicInput,
  isPlainCarrier,
  suspendsFunction,
} from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrIf, IrInstrSlotWrite, IrValueId } from "../core/nodes.js";
import { rewriteBlocks } from "./rewriting.js";

const stringInput = (i: IrInstr | undefined) => intrinsicInput(i, "js.value.as_string");

/** Either a string projection or the same projection guarded by a string test with a literal fallback. */
function purePiece(piece: IrInstr | undefined, test: IrInstr | undefined, input: IrValueId) {
  if (!test) return stringInput(piece) === input;
  return piece?.kind === "if" && guardedStringInput(test, piece) === input;
}

function stores(box: IrInstr | undefined, write: IrInstr | undefined, slot: number, value: IrValueId | null) {
  return (
    box?.kind === "coerce.to_externref" &&
    !box.frameView &&
    box.alloc === undefined &&
    isPlainCarrier(box.resultType) &&
    box.value === value &&
    write?.kind === "slot.write" &&
    write.alloc === undefined &&
    write.slotIndex === slot &&
    write.value === box.result
  );
}

/** Cheap candidate check for the initial scan of the function. */
export function possibleSeparator(i: IrInstr | undefined): i is IrInstrIf {
  return i?.kind === "if" && i.else.length === 0 && i.then.length === 6 && i.then[5]!.kind === "slot.write";
}

/** The truth test and the guarded read-modify-write must refer to the same accumulator. */
function separatorArm(out: readonly IrInstr[], start: number, guard: IrInstrIf, slot: number) {
  const current = out[start - 2],
    truth = out[start - 1];
  if (
    current?.kind !== "slot.read" ||
    current.slotIndex !== slot ||
    current.result !== guard.elseValue ||
    truth?.result !== guard.cond ||
    intrinsicInput(truth, "js.value.to_boolean") !== current.result
  )
    return;
  const [read, sep, text, first, held, store] = guard.then;
  if (
    read?.kind !== "slot.read" ||
    read.slotIndex !== slot ||
    sep?.kind !== "string.const" ||
    sep.message ||
    !immutableConcat(first) ||
    first.rhs !== sep.result ||
    first.lhs !== text?.result ||
    stringInput(text) !== read.result ||
    held?.result !== guard.thenValue ||
    !stores(held, store, slot, first.result)
  )
    return;
  return { inputs: [read, sep, text], first };
}

/** Replace the discarded assignment in `s && (s += sep); s += part` with a single expression.
 * The two as_string casts require a primitive string on both paths, so the false prefix is empty.
 * Only reads of another local and pure projections can move ahead of the separator.
 */
function joinAt(write: IrInstrSlotWrite, out: IrInstr[], uses: Uint32Array) {
  const box = out.at(-1),
    root = out.at(-2),
    piece = out.at(-3);
  const slot = write.slotIndex;
  if (!immutableConcat(root) || !stores(box, write, slot, root.result) || piece?.result !== root.rhs) return;
  // Count back from the final store over the box, concat, piece (possibly with
  // a type test), prefix cast, two loads and the conditional separator.
  const test = piece.kind === "if" ? out.at(-4) : undefined;
  const start = out.length - (test ? 8 : 7);
  const guard = out[start],
    prefix = out[start + 1],
    part = out[start + 2],
    cast = out[start + 3];
  if (
    !possibleSeparator(guard) ||
    guard.alloc !== undefined ||
    guard.result === null ||
    uses[guard.result] !== 0 ||
    prefix?.kind !== "slot.read" ||
    prefix.alloc !== undefined ||
    prefix.slotIndex !== slot ||
    uses[prefix.result!] !== 1 ||
    cast?.result !== root.lhs ||
    cast.alloc !== undefined ||
    stringInput(cast) !== prefix.result ||
    uses[root.lhs] !== 1 ||
    part?.kind !== "slot.read" ||
    part.slotIndex === slot ||
    !purePiece(piece, test, part.result!)
  )
    return;
  const arm = separatorArm(out, start, guard, slot);
  if (!arm) return;
  // Keep the allocation identities on the original operations. The inner concat now has a single
  // consumer in the same arm, so ordinary concat batching can absorb it and DCE can retire it.
  const append = { ...root, lhs: arm.first.result!, result: guard.result };
  const joined = {
    ...guard,
    result: root.result,
    resultType: root.resultType,
    then: [...arm.inputs, arm.first, append],
    thenValue: guard.result,
    elseValue: root.rhs,
  };
  out.splice(start, out.length - start, part, ...(test ? [test] : []), piece, joined, box!);
}

export function joinSeparators(fn: IrFunction, uses: Uint32Array): IrFunction {
  if (suspendsFunction(fn)) return fn;
  const blocks = rewriteBlocks(fn, (i, out) => {
    if (i.kind === "slot.write") joinAt(i, out, uses);
    out.push(i);
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks };
}
