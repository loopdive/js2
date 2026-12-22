// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import {
  arrayLikeReceiver,
  copyPresent,
  deleteOrThrow,
  indexKey,
  lengthOfArrayLike,
  setLength,
} from "./dynamic-array-like.js";
import { setArguments } from "./dynamic-array-push.js";
import { moveElement } from "./dynamic-array-shift.js";
import { arraySpeciesCreate, isArrayValue } from "./dynamic-array-species.js";
import { DOWN, callArguments, descending, indexLoop } from "./dynamic-index-loop.js";
import { nonNegative, relativeIndex, truncatedNumber } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { passedArgument, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, booleanOf, numberConst, statementIf } from "./dynamic-value-types.js";

const METHOD = "splice";
/** The position of the first item among the arguments, after `start` and `deleteCount`. */
const FIRST_ITEM = 2;

/**
 * (#8518) Array.prototype.splice (§23.1.3.31): the removed elements go into the array ArraySpeciesCreate answers, the
 * elements behind them move by the difference between the items and the removed ones, then the items and `length` are
 * Set. A length past 2^53 - 1 is the TypeError before anything is created.
 */
export function arraySplice(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, args } = call;
  const splice =
    (object: IrValueId) =>
    (r: IrValueId): IrInstr[] => {
      const [length, start, skip, count, two, extra, items, tail, end, max, fits] = Array.from({ length: 11 }, b.fresh);
      const read = lengthOfArrayLike(b, instr, object, length);
      const given = callArguments(b, `${METHOD} item`, call, count, FIRST_ITEM);
      const replace = (removed: IrValueId): IrInstr[] => {
        const firstItem = b.fresh();
        return [
          ...removeElements(b, instr, object, start, skip, removed, read.key),
          ...moveTail(b, object, { start, skip, items, tail, length, end }),
          difference(start, two, firstItem),
          ...setArguments(b, METHOD, object, firstItem, given),
          ...setLength(b, instr, METHOD, object, read.key, end),
        ];
      };
      return [
        ...read.instrs,
        ...relativeIndex(b, instr, args[0], length, start),
        ...skipCount(b, call, start, length, skip),
        given.count,
        numberConst(FIRST_ITEM, two),
        difference(count, two, extra),
        ...nonNegative(b, extra, items),
        difference(length, skip, tail),
        sum(tail, items, end),
        numberConst(Number.MAX_SAFE_INTEGER, max),
        booleanOf("f64.le", end, max, fits),
        b.branch(
          fits,
          replace,
          (s) => typeErrorAnswer(b, instr, `Array.prototype.${METHOD} would make the length exceed 2^53 - 1`, s),
          r,
          CARRIER,
        ),
      ];
    };
  const onString = `Array.prototype.${METHOD} on a String: it would write its String object, then fail to set its length`;
  return arrayLikeReceiver(b, call, METHOD, (r) => b.abort(instr, onString, r), splice, result);
}

const sum = (lhs: IrValueId, rhs: IrValueId, result: IrValueId): IrInstr => ({
  kind: "binary",
  op: "f64.add",
  lhs,
  rhs,
  result,
  resultType: F64,
});
const difference = (lhs: IrValueId, rhs: IrValueId, result: IrValueId): IrInstr => ({
  kind: "binary",
  op: "f64.sub",
  lhs,
  rhs,
  result,
  resultType: F64,
});

/**
 * Steps 6-7: how many elements from `start` on go. That is none without arguments, all with one, and else
 * `deleteCount`, clamped to those there are.
 */
function skipCount(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  start: IrValueId,
  length: IrValueId,
  skip: IrValueId,
): IrInstr[] {
  const [available, hasStart, hasCount] = [b.fresh(), b.fresh(), b.fresh()];
  const first = passedArgument(b, call, 0, hasStart);
  const second = passedArgument(b, call, 1, hasCount);
  const requested = (r: IrValueId): IrInstr[] => {
    const [whole, positive] = [b.fresh(), b.fresh()];
    return [
      ...truncatedNumber(b, call.instr, second.value, whole),
      ...nonNegative(b, whole, positive),
      b.intrinsic(call.instr, "math.min", [positive, available], r),
    ];
  };
  const unrequested = (r: IrValueId): IrInstr[] => {
    const none = b.fresh();
    return [
      numberConst(0, none),
      { kind: "select", condition: hasStart, whenTrue: available, whenFalse: none, result: r, resultType: F64 },
    ];
  };
  return [
    difference(length, start, available),
    ...first.instrs,
    ...second.instrs,
    b.branch(hasCount, requested, unrequested, skip, F64),
  ];
}

/** Steps 9-13: the `skip` elements of `object` from `start` on, holes as holes, in the new array `removed`. */
function removeElements(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  start: IrValueId,
  skip: IrValueId,
  removed: IrValueId,
  lengthKey: IrValueId,
): IrInstr[] {
  const [isArray, descriptor, end] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    ...isArrayValue(b, instr, object, isArray),
    arraySpeciesCreate(b, instr, object, isArray, skip, removed),
    numberConst(FULL_DATA_DESCRIPTOR, descriptor),
    sum(start, skip, end),
    ...indexLoop(b, `${METHOD} removed index`, start, end, (index) =>
      copyPresent(b, object, index, removed, { op: "f64.sub", by: start }, descriptor),
    ),
    ...setLength(b, instr, METHOD, removed, lengthKey, skip),
  ];
}

/**
 * Steps 15-16: each element behind the removed ones moves from `k + skip` to `k + items`, `k` from `start` to `tail`:
 * up from the first where they come closer, after which the indices from `end` on are deleted from the last one down;
 * else down from the last one.
 */
function moveTail(
  b: ObjectStaticBuilders,
  object: IrValueId,
  { start, skip, items, tail, length, end }: Record<"start" | "skip" | "items" | "tail" | "length" | "end", IrValueId>,
): IrInstr[] {
  const [one, closer, further, beforeStart, beforeEnd] = Array.from({ length: 5 }, b.fresh);
  const last = descending(b, length);
  const lastMoved = descending(b, tail);
  const move = (index: IrValueId): IrInstr[] => {
    const [from, to] = [b.fresh(), b.fresh()];
    return [sum(index, skip, from), sum(index, items, to), ...moveElement(b, METHOD, object, from, to)];
  };
  const remove = (index: IrValueId): IrInstr[] => {
    const key = b.fresh();
    return [...indexKey(b, index, key), ...deleteOrThrow(b, METHOD, object, key)];
  };
  return [
    numberConst(1, one),
    booleanOf("f64.lt", items, skip, closer),
    booleanOf("f64.lt", skip, items, further),
    statementIf(closer, [
      ...indexLoop(b, `${METHOD} index`, start, tail, move),
      ...last.instrs,
      difference(end, one, beforeEnd),
      ...indexLoop(b, `${METHOD} deleted index`, last.first, beforeEnd, remove, DOWN),
    ]),
    statementIf(further, [
      ...lastMoved.instrs,
      difference(start, one, beforeStart),
      ...indexLoop(b, `${METHOD} index down`, lastMoved.first, beforeStart, move, DOWN),
    ]),
  ];
}
