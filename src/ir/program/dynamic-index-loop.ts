// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The one loop of the dynamic-value legalization ({@link slotLoop}): an f64 index in its own slot of the function
 * (`ObjectStaticBuilders.slot`), for a built-in that visits a run-time number of elements. Counted up by one:
 * String.fromCharCode's and Array.prototype.push's argument vector and Array.prototype.join's elements
 * ({@link indexLoop}), Array.prototype.indexOf's elements ({@link indexSearch}). Stepped by its user: (#7933) a keyed
 * collection's live entries and its constructor's iterable.
 */
import { IR_CLOSURE_ARGUMENT } from "../core/closure-invocation-callables.js";
import { argumentCount, closureCall } from "./dynamic-realm-calls.js";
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

/**
 * The arguments of a built-in's call (`args`, or the caller's vector where the realm's built-in caller made it): their
 * `count` into the Number `count`, and `each`, the visit of every one with its index after the count.
 */
export function callArguments(
  b: Builders,
  name: string,
  { args, argumentVector }: { readonly args: readonly IrValueId[]; readonly argumentVector?: IrValueId },
  count: IrValueId,
) {
  return {
    count: argumentVector === undefined ? numberConst(args.length, count) : argumentCount(argumentVector, count),
    each: (visit: (value: IrValueId, index: IrValueId) => IrInstr[]): IrInstr[] => {
      if (argumentVector === undefined)
        return args.flatMap((value, position) => {
          const index = b.fresh();
          return [numberConst(position, index), ...visit(value, index)];
        });
      const zero = b.fresh();
      return [numberConst(0, zero), ...forEachArgument(b, name, argumentVector, zero, count, visit)];
    },
  };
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
 * The loop over the index in `slot`, from `start` while `proceeds` holds of it (into its Boolean result), where `step`
 * runs an index's body and answers the next one. The condition runs again on every round, so its bound may be one the
 * body moves (an array's length, a collection's entries).
 */
export function slotLoop(
  b: Pick<Builders, "fresh">,
  slot: number,
  start: IrValueId,
  proceeds: IndexTest,
  step: (index: IrValueId, next: IrValueId) => IrInstr[],
): IrInstr[] {
  const [check, proceed, index, next] = Array.from({ length: 4 }, b.fresh);
  return [
    writeSlot(slot, start),
    {
      kind: "while.loop",
      cond: [readSlot(slot, check), ...proceeds(check, proceed)],
      condValue: proceed,
      body: [readSlot(slot, index), ...step(index, next), writeSlot(slot, next)],
      result: null,
      resultType: null,
    },
  ];
}

/** `index + 1` into `result`: the step of a loop that counts up by one. */
export function successor(b: Pick<Builders, "fresh">, index: IrValueId, result: IrValueId): IrInstr[] {
  const one = b.fresh();
  return [numberConst(1, one), { kind: "binary", op: "f64.add", lhs: index, rhs: one, result, resultType: F64 }];
}

/**
 * {@link slotLoop} counting up by one from `start` while below `end`, running `body` at each index; with `until`, it
 * also stops at the first index where `until` holds (the condition's extension).
 */
function countUp(
  b: Builders,
  slot: number,
  start: IrValueId,
  end: IrValueId,
  body: (index: IrValueId) => IrInstr[],
  until?: IndexTest,
): IrInstr[] {
  const below = (index: IrValueId, result: IrValueId): IrInstr => ({
    kind: "binary",
    op: "f64.lt",
    lhs: index,
    rhs: end,
    result,
    resultType: BOOLEAN,
  });
  const proceeds: IndexTest =
    until === undefined
      ? (index, result) => [below(index, result)]
      : (index, result) => {
          const inRange = b.fresh();
          const unfound = (r: IrValueId): IrInstr[] => {
            const found = b.fresh();
            return [
              ...until(index, found),
              { kind: "unary", op: "i32.eqz", rand: found, result: r, resultType: BOOLEAN },
            ];
          };
          return [below(index, inRange), b.branch(inRange, unfound, (r) => [booleanConst(false, r)], result, BOOLEAN)];
        };
  return slotLoop(b, slot, start, proceeds, (index, next) => [...body(index), ...successor(b, index, next)]);
}
