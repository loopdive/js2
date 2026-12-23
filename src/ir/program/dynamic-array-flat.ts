// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { callbackMethod, type Iteration } from "./dynamic-array-callback.js";
import { arrayOfValues } from "./dynamic-array-constructors.js";
import {
  STRING_ELEMENTS,
  appendAt,
  arrayLikeElements,
  arrayLikeReceiver,
  createDataElement,
  elementAt,
  emptyArray,
  indexKey,
  lengthOfArrayLike,
  presentElement,
} from "./dynamic-array-like.js";
import { arraySpeciesCreate, isArrayValue } from "./dynamic-array-species.js";
import { INDEX, VALUE, indexLoop, readSlot, slotLoop, successor, writeSlot } from "./dynamic-index-loop.js";
import { truncatedNumber } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  BOOLEAN,
  CARRIER,
  F64,
  booleanConst,
  booleanOf,
  difference,
  numberConst,
  statementIf,
} from "./dynamic-value-types.js";

const METHOD = "flat";

/** (#8522) §23.1.3.13: the elements of the receiver, those of an Array among them down to `depth` levels. */
export function arrayFlat(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, args } = call;
  const build =
    (object: IrValueId) =>
    (out: IrValueId): IrInstr[] => {
      const [length, depth, isArray, zero] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
      return [
        ...lengthOfArrayLike(b, instr, object, length).instrs,
        ...depthArgument(b, instr, args[0], depth),
        numberConst(0, zero),
        ...isArrayValue(b, instr, object, isArray),
        arraySpeciesCreate(b, instr, object, isArray, zero, out),
        ...flattenInto(b, instr, { object, length, depth, zero }, out),
      ];
    };
  return arrayLikeReceiver(b, call, METHOD, STRING_ELEMENTS, build, result);
}

/** Steps 3-4: 1 without an argument or for `undefined`, else its integer; NaN, like a negative one, is no level. */
function depthArgument(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  depth: IrValueId,
): IrInstr[] {
  if (value === undefined) return [numberConst(1, depth)];
  const missing = b.holds(instr, value, ["undefined"]);
  return [
    ...missing.instrs,
    b.branch(
      missing.cond,
      (r) => [numberConst(1, r)],
      (r) => truncatedNumber(b, instr, value, r),
      depth,
      F64,
    ),
  ];
}

/**
 * FlattenIntoArray (§23.1.3.13.1) without its recursion, so that no nesting exhausts the stack: one walk over the
 * innermost open array, whose outer ones wait in a list of `[array, next index, length]` by level.
 */
function flattenInto(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  { object, length, depth, zero }: Readonly<Record<"object" | "length" | "depth" | "zero", IrValueId>>,
  target: IrValueId,
): IrInstr[] {
  const [source, end] = [b.slot("flat source", VALUE), b.slot("flat source length", INDEX)];
  const [level, resume] = [b.slot("flat level", INDEX), b.slot("flat resumed index", INDEX)];
  const next = b.slot("flat result index", INDEX);
  const open = b.fresh();
  const inner = (index: IrValueId, result: IrValueId): IrInstr[] => {
    const limit = b.fresh();
    return [readSlot(end, limit), booleanOf("f64.lt", index, limit, result)];
  };
  const nested = (result: IrValueId): IrInstr[] => {
    const at = b.fresh();
    return [readSlot(level, at), booleanOf("f64.lt", zero, at, result)];
  };
  const visit = (index: IrValueId): IrInstr[] => {
    const [from, key, after] = [b.fresh(), b.fresh(), b.fresh()];
    const place = (element: IrValueId): IrInstr[] => {
      const [at, deeper, opens] = [b.fresh(), b.fresh(), b.fresh()];
      return [
        readSlot(level, at),
        booleanOf("f64.lt", at, depth, deeper),
        b.branch(
          deeper,
          (r) => isArrayValue(b, instr, element, r),
          (r) => [booleanConst(false, r)],
          opens,
          BOOLEAN,
        ),
        statementIf(opens, enter(element, from, after, at), appendAt(b, next, target, element)),
      ];
    };
    return [
      ...successor(b, index, after),
      writeSlot(resume, after),
      readSlot(source, from, CARRIER),
      ...indexKey(b, index, key),
      ...presentElement(b, from, key, place),
    ];
  };
  const enter = (element: IrValueId, from: IrValueId, after: IrValueId, at: IrValueId): IrInstr[] => {
    const [boxedAfter, limit, boxedLimit, frame, count, deeper] = Array.from({ length: 6 }, b.fresh);
    return [
      b.intrinsic(instr, "js.number.box", [after], boxedAfter),
      readSlot(end, limit),
      b.intrinsic(instr, "js.number.box", [limit], boxedLimit),
      ...arrayOfValues(b, [from, boxedAfter, boxedLimit], frame),
      ...createDataElement(b, open, at, frame),
      ...lengthOfArrayLike(b, instr, element, count).instrs,
      writeSlot(source, element),
      writeSlot(end, count),
      ...successor(b, at, deeper),
      writeSlot(level, deeper),
      writeSlot(resume, zero),
    ];
  };
  const leave = (): IrInstr[] => {
    const [one, at, outer, frame, first, second] = Array.from({ length: 6 }, b.fresh);
    const [from, after, limit, afterNumber, limitNumber] = Array.from({ length: 5 }, b.fresh);
    b.kinds.learn(after, ["number"]);
    b.kinds.learn(limit, ["number"]);
    return [
      numberConst(1, one),
      readSlot(level, at),
      difference(at, one, outer),
      writeSlot(level, outer),
      ...elementAt(b, open, outer, frame),
      ...elementAt(b, frame, zero, from),
      numberConst(1, first),
      ...elementAt(b, frame, first, after),
      ...b.toNumber(instr, after, afterNumber),
      numberConst(2, second),
      ...elementAt(b, frame, second, limit),
      ...b.toNumber(instr, limit, limitNumber),
      writeSlot(source, from),
      writeSlot(end, limitNumber),
      writeSlot(resume, afterNumber),
    ];
  };
  return [
    ...emptyArray(b, open),
    writeSlot(source, object),
    writeSlot(end, length),
    writeSlot(level, zero),
    writeSlot(next, zero),
    ...slotLoop(
      b,
      b.slot("flat index", INDEX),
      zero,
      (index, proceeds) => {
        const within = b.fresh();
        return [...inner(index, within), b.branch(within, (r) => [booleanConst(true, r)], nested, proceeds, BOOLEAN)];
      },
      (index, following) => {
        const within = b.fresh();
        return [...inner(index, within), statementIf(within, visit(index), leave()), readSlot(resume, following)];
      },
    ),
  ];
}

/** (#8522) §23.1.3.14: each present element's mapped value, or the present elements of one that is an Array. */
const flatMapped: Iteration = (b, instr, v, length, result) => {
  const isArray = b.fresh();
  const next = b.slot("flatMap result index", INDEX);
  const append = (value: IrValueId): IrInstr[] => appendAt(b, next, result, value);
  const appendElements = (source: IrValueId): IrInstr[] => {
    const count = b.fresh();
    return [
      ...lengthOfArrayLike(b, instr, source, count).instrs,
      ...indexLoop(b, "flatMap mapped index", v.zero, count, (index) => {
        const key = b.fresh();
        return [...indexKey(b, index, key), ...presentElement(b, source, key, append)];
      }),
    ];
  };
  return [
    ...v.start,
    ...isArrayValue(b, instr, v.object, isArray),
    arraySpeciesCreate(b, instr, v.object, isArray, v.zero, result),
    writeSlot(next, v.zero),
    ...indexLoop(b, "flatMap index", v.zero, length, (index) => {
      const [key, has, value, mapped, spreads] = Array.from({ length: 5 }, b.fresh);
      return [
        ...v.present(index, key, has),
        statementIf(has, [
          ...v.call(index, key, value, mapped),
          ...isArrayValue(b, instr, mapped, spreads),
          statementIf(spreads, appendElements(mapped), append(mapped)),
        ]),
      ];
    }),
  ];
};

export const arrayFlatMap = callbackMethod("flatMap", flatMapped, arrayLikeElements);
