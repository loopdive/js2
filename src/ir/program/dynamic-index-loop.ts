// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The one loop of the dynamic-value legalization: an f64 index counted up in its own slot of the function
 * (`ObjectStaticBuilders.slot`), for a built-in that visits a run-time number of elements: String.fromCharCode's
 * and Array.prototype.push's argument vector and Array.prototype.join's elements ({@link indexLoop}),
 * Array.prototype.indexOf's elements ({@link indexSearch}).
 */
import { IR_CLOSURE_ARGUMENT } from "../core/closure-invocation-callables.js";
import { closureCall } from "./dynamic-realm-calls.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { BOOLEAN, F64, booleanConst, numberConst } from "./dynamic-value-types.js";

type Builders = Pick<ObjectStaticBuilders, "fresh" | "branch" | "slot">;
const INDEX = { kind: "f64" } as const;
/** Instructions over the index `index` into the Boolean `result`. */
type IndexTest = (index: IrValueId, result: IrValueId) => IrInstr[];

/** The read of the slot `slotIndex` (of type `resultType`, an index by default) into `result`. */
export const readSlot = (slotIndex: number, result: IrValueId, resultType: IrType = F64): IrInstr => ({
  kind: "slot.read",
  slotIndex,
  result,
  resultType,
});

/** The write of `value` into the slot `slotIndex`. */
export const writeSlot = (slotIndex: number, value: IrValueId): IrInstr => ({
  kind: "slot.write",
  slotIndex,
  value,
  result: null,
  resultType: null,
});

/** `for (index = start; index < end; index++) body(index)`, in the slot named `name`. */
export const indexLoop = (
  b: Builders,
  name: string,
  start: IrValueId,
  end: IrValueId,
  body: (index: IrValueId) => IrInstr[],
): IrInstr[] => countUp(b, b.slot(name, INDEX), start, end, body);

/** Visit each argument in a caller vector, passing the value and its index. */
export function forEachArgument(
  b: Builders,
  name: string,
  vector: IrValueId,
  zero: IrValueId,
  count: IrValueId,
  visit: (value: IrValueId, index: IrValueId) => IrInstr[],
): IrInstr[] {
  return indexLoop(b, name, zero, count, (index) => {
    const value = b.fresh();
    return [closureCall(IR_CLOSURE_ARGUMENT, [vector, index], value), ...visit(value, index)];
  });
}

/** The first index from `start` below `end` where `test` holds, else `end`, into `result`; in the slot named `name`. */
export function indexSearch(
  b: Builders,
  name: string,
  start: IrValueId,
  end: IrValueId,
  test: IndexTest,
  result: IrValueId,
): IrInstr[] {
  const slot = b.slot(name, INDEX);
  return [...countUp(b, slot, start, end, () => [], test), readSlot(slot, result)];
}

/**
 * The loop over `slot` from `start` while below `end`, running `body` at each index; with `until`, it also stops at
 * the first index where `until` holds (the condition's extension).
 */
function countUp(
  b: Builders,
  slot: number,
  start: IrValueId,
  end: IrValueId,
  body: (index: IrValueId) => IrInstr[],
  until?: IndexTest,
): IrInstr[] {
  const [one, check, inRange, index] = Array.from({ length: 4 }, b.fresh);
  const cond: IrInstr[] = [
    readSlot(slot, check),
    { kind: "binary", op: "f64.lt", lhs: check, rhs: end, result: inRange, resultType: BOOLEAN },
  ];
  let proceed = inRange;
  if (until !== undefined) {
    proceed = b.fresh();
    const unfound = (r: IrValueId): IrInstr[] => {
      const found = b.fresh();
      return [...until(check, found), { kind: "unary", op: "i32.eqz", rand: found, result: r, resultType: BOOLEAN }];
    };
    cond.push(b.branch(inRange, unfound, (r) => [booleanConst(false, r)], proceed, BOOLEAN));
  }
  const steps = body(index);
  const next = b.fresh();
  return [
    numberConst(1, one),
    writeSlot(slot, start),
    {
      kind: "while.loop",
      cond,
      condValue: proceed,
      body: [
        readSlot(slot, index),
        ...steps,
        { kind: "binary", op: "f64.add", lhs: index, rhs: one, result: next, resultType: F64 },
        writeSlot(slot, next),
      ],
      result: null,
      resultType: null,
    },
  ];
}
