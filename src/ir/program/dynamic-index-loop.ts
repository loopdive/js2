// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The one loop of the dynamic-value legalization ({@link slotLoop}): an f64 index in its own slot of the function
 * (`ObjectStaticBuilders.slot`), for a built-in that visits a run-time number of elements. Counted up by one:
 * String.fromCharCode's and Array.prototype.push's argument vector and Array.prototype.join's elements
 * ({@link indexLoop}), Array.prototype.indexOf's elements ({@link indexSearch}); (#8100) counted down for
 * Array.prototype.reduceRight's and lastIndexOf's. Stepped by its user: (#7933) a keyed collection's live entries and
 * its constructor's iterable.
 */
import { IR_CLOSURE_ARGUMENT } from "../core/closure-invocation-callables.js";
import { argumentCountOf, closureCall } from "./dynamic-realm-calls.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { BOOLEAN, CARRIER, F64, booleanConst, difference, numberConst } from "./dynamic-value-types.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";

type Builders = Pick<ObjectStaticBuilders, "fresh" | "branch" | "slot">;
/** The slot type of an index, and of a value an algorithm keeps across a loop's rounds. */
export const INDEX = { kind: "f64" } as const;
export const VALUE = { kind: "externref" } as const;
/** (#8429) The slot type of an i32 position in a string. */
export const POSITION = { kind: "i32" } as const;
/** Instructions over the index `index` into the Boolean `result`. */
type IndexTest = (index: IrValueId, result: IrValueId) => IrInstr[];
/**
 * How a loop counts: up by one while below its end, or (#8100) down by one while above it (an end of -1 visits every
 * index down to 0).
 */
export interface Direction {
  readonly within: "f64.lt" | "f64.gt";
  readonly step: "f64.add" | "f64.sub";
}
export const UP: Direction = { within: "f64.lt", step: "f64.add" };
export const DOWN: Direction = { within: "f64.gt", step: "f64.sub" };

/** The read of the slot `slotIndex` (of type `resultType`, an index by default) into `result`. */
export const readSlot = (slotIndex: number, result: IrValueId, resultType: IrType = F64): IrInstr => ({
  kind: "slot.read",
  slotIndex,
  result,
  resultType,
});

/** A read of a slot into a value of known kinds. */
export interface SlotValue {
  readonly value: IrValueId;
  readonly read: IrInstr;
}

/** A read of the slot `slot` into a fresh value of `kinds`. */
export function slotValue(
  b: Pick<ObjectStaticBuilders, "fresh" | "kinds">,
  slot: number,
  kinds: readonly CarrierKind[],
): SlotValue {
  const value = b.fresh();
  b.kinds.learn(value, kinds);
  return { value, read: readSlot(slot, value, CARRIER) };
}

/** The write of `value` into the slot `slotIndex`. */
export const writeSlot = (slotIndex: number, value: IrValueId): IrInstr => ({
  kind: "slot.write",
  slotIndex,
  value,
  result: null,
  resultType: null,
});

/** `for (index = start; index < end; index++) body(index)` (or down, by `direction`), in the slot named `name`. */
export const indexLoop = (
  b: Builders,
  name: string,
  start: IrValueId,
  end: IrValueId,
  body: (index: IrValueId) => IrInstr[],
  direction: Direction = UP,
): IrInstr[] => count(b, b.slot(name, INDEX), start, end, direction, body);

/** Visit each argument in a caller vector from the index `start` on, passing the value and its index. */
export function forEachArgument(
  b: Builders,
  name: string,
  vector: IrValueId,
  start: IrValueId,
  count: IrValueId,
  visit: (value: IrValueId, index: IrValueId) => IrInstr[],
): IrInstr[] {
  return indexLoop(b, name, start, count, (index) => {
    const value = b.fresh();
    return [closureCall(IR_CLOSURE_ARGUMENT, [vector, index], value), ...visit(value, index)];
  });
}

/**
 * The arguments of a built-in's call (`args`, or the caller's vector where the realm's built-in caller made it): their
 * `count` into the Number `count`, and `each`, the visit of every one from the position `first` on with its index, after
 * the count.
 */
export function callArguments(b: Builders, name: string, call: BuiltinCall, count: IrValueId, first = 0) {
  const { args, argumentVector } = call;
  return {
    count: argumentCountOf(call, count),
    each: (visit: (value: IrValueId, index: IrValueId) => IrInstr[]): IrInstr[] => {
      if (argumentVector === undefined)
        return args.slice(first).flatMap((value, position) => {
          const index = b.fresh();
          return [numberConst(first + position, index), ...visit(value, index)];
        });
      const start = b.fresh();
      return [numberConst(first, start), ...forEachArgument(b, name, argumentVector, start, count, visit)];
    },
  };
}

/** A count's first index and its end, defined by `instrs`. */
export interface Bounds {
  readonly instrs: IrInstr[];
  readonly first: IrValueId;
  readonly end: IrValueId;
}

/** (#8100) The bounds of a count {@link UP} from `first` to `end`, both already defined. */
export const ascending = (first: IrValueId, end: IrValueId): Bounds => ({ instrs: [], first, end });

/** (#8100) The first index (`length - 1`) and the end (-1) of a count {@link DOWN} over `length` elements. */
export function descending(b: Pick<Builders, "fresh">, length: IrValueId): Bounds {
  const [one, first, end] = [b.fresh(), b.fresh(), b.fresh()];
  const instrs: IrInstr[] = [numberConst(1, one), difference(length, one, first), numberConst(-1, end)];
  return { instrs, first, end };
}

/**
 * The first index from `start` before `end` in `direction` where `test` holds, else `end`, into `result`; in the slot
 * named `name`.
 */
export function indexSearch(
  b: Builders,
  name: string,
  start: IrValueId,
  end: IrValueId,
  test: IndexTest,
  result: IrValueId,
  direction: Direction = UP,
): IrInstr[] {
  const slot = b.slot(name, INDEX);
  return [...count(b, slot, start, end, direction, () => [], test), readSlot(slot, result)];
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

/** `index + 1` (or `index - 1`, by `direction`) into `result`: the step of a loop that counts by one. */
export function successor(
  b: Pick<Builders, "fresh">,
  index: IrValueId,
  result: IrValueId,
  direction: Direction = UP,
): IrInstr[] {
  const one = b.fresh();
  return [numberConst(1, one), { kind: "binary", op: direction.step, lhs: index, rhs: one, result, resultType: F64 }];
}

/**
 * {@link slotLoop} counting by one in `direction` from `start` while before `end`, running `body` at each index; with
 * `until`, it also stops at the first index where `until` holds (the condition's extension).
 */
function count(
  b: Builders,
  slot: number,
  start: IrValueId,
  end: IrValueId,
  direction: Direction,
  body: (index: IrValueId) => IrInstr[],
  until?: IndexTest,
): IrInstr[] {
  const before = (index: IrValueId, result: IrValueId): IrInstr => ({
    kind: "binary",
    op: direction.within,
    lhs: index,
    rhs: end,
    result,
    resultType: BOOLEAN,
  });
  const proceeds: IndexTest =
    until === undefined
      ? (index, result) => [before(index, result)]
      : (index, result) => {
          const inRange = b.fresh();
          const unfound = (r: IrValueId): IrInstr[] => {
            const found = b.fresh();
            return [
              ...until(index, found),
              { kind: "unary", op: "i32.eqz", rand: found, result: r, resultType: BOOLEAN },
            ];
          };
          return [before(index, inRange), b.branch(inRange, unfound, (r) => [booleanConst(false, r)], result, BOOLEAN)];
        };
  return slotLoop(b, slot, start, proceeds, (index, next) => [...body(index), ...successor(b, index, next, direction)]);
}
