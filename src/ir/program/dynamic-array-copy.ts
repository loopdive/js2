// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7914) Array.prototype.slice (§23.1.3.28) and splice (§23.1.3.31): each copies a run of `this`'s present elements
 * into ArraySpeciesCreate's array (`dynamic-array-species.ts`), at their offset in the run, then Sets its `length`.
 * splice then moves the elements after the run in place (up where it shrinks, down where it grows), deletes the
 * surplus, Sets the items and the new `length`.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ReceiverCall } from "./builtin-method-algorithms.js";
import {
  STRING_ELEMENTS,
  argumentsFrom,
  arrayLikeReceiver,
  createDataProperty,
  deleteOrThrow,
  indexKey,
  lengthOfArrayLike,
  whereArgument,
  relativeIndex,
  setLength,
  setOrThrow,
} from "./dynamic-array-like.js";
import { arraySpeciesCreate, isArrayObject } from "./dynamic-array-species.js";
import { indexLoop } from "./dynamic-index-loop.js";
import { nonNegative, truncatedNumber } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, F64, booleanOf, carried, numberConst, numberOf, statementIf } from "./dynamic-value-types.js";

/**
 * ArraySpeciesCreate(`object`, `count`) into `result`, holding `object`'s present elements from `start` at their offset
 * from it, then its `length` Set to `count`.
 */
function copyRun(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  object: IrValueId,
  start: IrValueId,
  count: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [isArray, zero] = [b.fresh(), b.fresh()];
  const copy = (offset: IrValueId): IrInstr[] => {
    const [from, fromKey, present, value, toKey] = Array.from({ length: 5 }, b.fresh);
    return [
      numberOf("f64.add", start, offset, from),
      ...indexKey(b, from, fromKey),
      realmCall("js.object.has", [object, fromKey], present),
      statementIf(present, [
        realmCall("js.object.get", [object, fromKey, object], value),
        ...indexKey(b, offset, toKey),
        ...createDataProperty(b, result, toKey, value),
      ]),
    ];
  };
  return [
    ...isArrayObject(b, object, isArray),
    arraySpeciesCreate(b, instr, object, isArray, count, result),
    numberConst(0, zero),
    ...indexLoop(b, `${method} copy index`, zero, count, copy),
    ...setLengthOf(b, instr, method, result, count),
  ];
}

/** slice(start, end): the run from the relative start to the relative end (`len` where `end` is `undefined`). */
export function arraySlice(b: ObjectStaticBuilders, call: ReceiverCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    args: [start, end],
  } = call;
  const slice =
    (object: IrValueId): Arm =>
    (r) => {
      const [length, first, final, span, count] = Array.from({ length: 5 }, b.fresh);
      // An `undefined` end is `len` itself (`len + 0`), where ToIntegerOrInfinity would read 0.
      const atLength: Arm = (s) => {
        const zero = b.fresh();
        return [numberConst(0, zero), numberOf("f64.add", length, zero, s)];
      };
      const relativeEnd = (into: IrValueId): IrInstr[] => {
        if (end === undefined) return atLength(into);
        const absent = b.holds(instr, end, ["undefined"]);
        return [
          ...absent.instrs,
          b.branch(absent.cond, atLength, (s) => relativeIndex(b, instr, end, length, s), into, F64),
        ];
      };
      return [
        ...lengthOfArrayLike(b, instr, object, length).instrs,
        ...(start === undefined ? [numberConst(0, first)] : relativeIndex(b, instr, start, length, first)),
        ...relativeEnd(final),
        numberOf("f64.sub", final, first, span),
        ...nonNegative(b, span, count),
        ...copyRun(b, instr, "slice", object, first, count, r),
      ];
    };
  return arrayLikeReceiver(b, call, "slice", STRING_ELEMENTS, slice, result);
}

/** The run-time abort of splice on a String or String object: the realm lacks a String's own index properties. */
const STRING_INDICES = "Array.prototype.splice on a String: the realm lacks its index properties";

/** The run after splice's start and the counts that move it. */
interface Tail {
  readonly length: IrValueId;
  readonly first: IrValueId;
  readonly deleted: IrValueId;
  readonly items: IrValueId;
  /** len - deleteCount: where the moved run ends. */
  readonly after: IrValueId;
  /** len - deleteCount + itemCount: the new length. */
  readonly grown: IrValueId;
}

/**
 * splice(start, deleteCount, ...items): the run of deleteCount elements (to the end where it is absent, none without
 * arguments) from the relative start is the answer; the elements after it move to follow the items, the surplus at the
 * end is deleted, the items are Set in place and `length` last.
 */
export function arraySplice(b: ObjectStaticBuilders, call: ReceiverCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    args: [start],
  } = call;
  const splice =
    (object: IrValueId): Arm =>
    (r) => {
      const [length, first, deleted, after, grown, max, fits, removed] = Array.from({ length: 8 }, b.fresh);
      const items = argumentsFrom(b, call, 2);
      const toEnd: Arm = (s) => [numberOf("f64.sub", length, first, s)];
      const counted =
        (count: IrValueId): Arm =>
        (s) => {
          const [whole, positive, rest] = [b.fresh(), b.fresh(), b.fresh()];
          return [
            ...truncatedNumber(b, instr, count, whole),
            ...nonNegative(b, whole, positive),
            ...toEnd(rest),
            b.intrinsic(instr, "math.min", [positive, rest], s),
          ];
        };
      const tail: Tail = { length, first, deleted, items: items.count, after, grown };
      return [
        ...lengthOfArrayLike(b, instr, object, length).instrs,
        ...(start === undefined ? [numberConst(0, first)] : relativeIndex(b, instr, start, length, first)),
        ...items.instrs,
        ...whereArgument(
          b,
          call,
          0,
          () => (s) => whereArgument(b, call, 1, counted, toEnd, s, F64),
          (s) => [numberConst(0, s)],
          deleted,
          F64,
        ),
        numberOf("f64.sub", length, deleted, after),
        numberOf("f64.add", after, items.count, grown),
        numberConst(Number.MAX_SAFE_INTEGER, max),
        booleanOf("f64.le", grown, max, fits),
        b.branch(
          fits,
          (s) => [
            ...copyRun(b, instr, "splice", object, first, deleted, removed),
            ...moveTail(b, object, tail),
            ...items.each("splice item", (value, position) => {
              const [index, key] = [b.fresh(), b.fresh()];
              return [
                numberOf("f64.add", first, position, index),
                ...indexKey(b, index, key),
                ...setOrThrow(b, "splice", object, key, value),
              ];
            }),
            ...setLengthOf(b, instr, "splice", object, grown),
            carried(removed, s),
          ],
          (s) => typeErrorAnswer(b, instr, "Array.prototype.splice would make the length exceed 2^53 - 1", s),
          r,
          CARRIER,
        ),
      ];
    };
  return arrayLikeReceiver(b, call, "splice", (r) => b.abort(instr, STRING_INDICES, r), splice, result);
}

/**
 * Steps 15–16: where the items are fewer than the deleted, the run after moves up from the start, then the surplus is
 * deleted from the end down; where they are more, it moves down from its end. Each move Sets the element where it is
 * present, else deletes its destination.
 */
function moveTail(b: ObjectStaticBuilders, object: IrValueId, tail: Tail): IrInstr[] {
  const { length, first, deleted, items, after, grown } = tail;
  const [one, last, beforeAfter, shrinks, grows] = Array.from({ length: 5 }, b.fresh);
  const move = (index: IrValueId): IrInstr[] => {
    const [from, to, fromKey, toKey, present, value] = Array.from({ length: 6 }, b.fresh);
    return [
      numberOf("f64.add", index, deleted, from),
      numberOf("f64.add", index, items, to),
      ...indexKey(b, from, fromKey),
      ...indexKey(b, to, toKey),
      realmCall("js.object.has", [object, fromKey], present),
      statementIf(
        present,
        [
          realmCall("js.object.get", [object, fromKey, object], value),
          ...setOrThrow(b, "splice", object, toKey, value),
        ],
        deleteOrThrow(b, "splice", object, toKey),
      ),
    ];
  };
  const remove = (index: IrValueId): IrInstr[] => {
    const key = b.fresh();
    return [...indexKey(b, index, key), ...deleteOrThrow(b, "splice", object, key)];
  };
  return [
    numberConst(1, one),
    numberOf("f64.sub", length, one, last),
    numberOf("f64.sub", after, one, beforeAfter),
    booleanOf("f64.lt", items, deleted, shrinks),
    booleanOf("f64.gt", items, deleted, grows),
    statementIf(
      shrinks,
      [
        ...indexLoop(b, "splice move index", first, after, move),
        ...indexLoop(b, "splice delete index", last, grown, remove, "down"),
      ],
      [statementIf(grows, indexLoop(b, "splice move index", beforeAfter, first, move, "down"))],
    ),
  ];
}

/** Set(`object`, "length", `length`, true) by `method`. */
function setLengthOf(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  object: IrValueId,
  length: IrValueId,
): IrInstr[] {
  const [text, key] = [b.fresh(), b.fresh()];
  return [b.text("length", text), carried(text, key), ...setLength(b, instr, method, object, key, length)];
}
