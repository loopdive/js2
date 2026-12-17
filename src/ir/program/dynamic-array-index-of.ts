// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { indexKey, wherePositive, type ElementsOf } from "./dynamic-array-like.js";
import { ascending, descending, DOWN, indexSearch, UP, type Bounds, type Direction } from "./dynamic-index-loop.js";
import { nonNegative, relativeIndex, truncatedNumber } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { passedArgument, realmCall } from "./dynamic-realm-calls.js";
import { boxedBoolean } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, booleanConst, booleanOf, numberConst } from "./dynamic-value-types.js";

/** The search's bounds, from its `length` (positive) and the call's fromIndex. */
type Range = (b: ObjectStaticBuilders, call: BuiltinCall, length: IrValueId) => Bounds;

/** How a search compares an element with the search element, and what it answers. */
interface Match {
  /** Whether the element of `object` at `key` matches `element`, into the Boolean `found`. */
  readonly matches: (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    object: IrValueId,
    key: IrValueId,
    element: IrValueId,
    found: IrValueId,
  ) => IrInstr[];
  /** The answer of a search that stopped at the Number `index`, matched where the Boolean `hit` holds. */
  readonly answer: (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    hit: IrValueId,
    index: IrValueId,
    result: IrValueId,
  ) => IrInstr[];
  /** The answer of an empty receiver. */
  readonly miss: (b: ObjectStaticBuilders, instr: IrInstr, result: IrValueId) => IrInstr[];
}

/** indexOf's and lastIndexOf's: a present element strictly equal to the search element; its index, else -1. */
const STRICT_INDEX: Match = {
  matches: (b, instr, object, key, element, found) => {
    const present = b.fresh();
    return [
      realmCall("js.object.has", [object, key], present),
      b.branch(
        present,
        (s) => {
          const value = b.fresh();
          return [
            realmCall("js.object.get", [object, key, object], value),
            b.intrinsic(instr, "js.value.strict_eq", [value, element], s),
          ];
        },
        (s) => [booleanConst(false, s)],
        found,
        BOOLEAN,
      ),
    ];
  },
  answer: (b, instr, hit, index, result) => [
    b.branch(
      hit,
      (r) => [b.intrinsic(instr, "js.number.box", [index], r)],
      (r) => STRICT_INDEX.miss(b, instr, r),
      result,
      CARRIER,
    ),
  ],
  miss: (b, instr, result) => {
    const number = b.fresh();
    return [numberConst(-1, number), b.intrinsic(instr, "js.number.box", [number], result)];
  },
};

/**
 * (#8122) includes': every element, a hole read as `undefined` (no HasProperty), SameValueZero to the search element:
 * strictly equal, or both NaN (§7.2.11), the one value not strictly equal to itself. The answer is whether one is.
 */
const SAME_VALUE_ZERO: Match = {
  matches: (b, instr, object, key, element, found) => {
    const [value, equal, valueItself, elementItself, either, bothNaN] = Array.from({ length: 6 }, b.fresh);
    return [
      realmCall("js.object.get", [object, key, object], value),
      b.intrinsic(instr, "js.value.strict_eq", [value, element], equal),
      b.intrinsic(instr, "js.value.strict_eq", [value, value], valueItself),
      b.intrinsic(instr, "js.value.strict_eq", [element, element], elementItself),
      booleanOf("i32.or", valueItself, elementItself, either),
      { kind: "unary", op: "i32.eqz", rand: either, result: bothNaN, resultType: BOOLEAN },
      booleanOf("i32.or", equal, bothNaN, found),
    ];
  },
  answer: (b, instr, hit, _index, result) => [b.intrinsic(instr, "js.boolean.box", [hit], result)],
  miss: (b, instr, result) => boxedBoolean(b, instr, (no) => [booleanConst(false, no)], result),
};

/**
 * The first index of its range in `direction` whose element `match`es the search element, answered by `match`; an
 * empty receiver answers its miss before fromIndex is converted.
 */
const elementSearch =
  (method: string, direction: Direction, rangeOf: Range, match: Match = STRICT_INDEX) =>
  (elementsOf: ElementsOf) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const {
      instr,
      args: [search],
    } = call;
    const elements = elementsOf(b, call, method);
    const find =
      (object: IrValueId) =>
      (r: IrValueId): IrInstr[] => {
        const [length, stopped, hit] = Array.from({ length: 3 }, b.fresh);
        const range = rangeOf(b, call, length);
        const element = search ?? b.fresh();
        const matches = (index: IrValueId, found: IrValueId): IrInstr[] => {
          const key = b.fresh();
          return [...indexKey(b, index, key), ...match.matches(b, instr, object, key, element, found)];
        };
        return [
          ...elements.length(object, length),
          ...wherePositive(
            b,
            length,
            (s) => [
              ...(search === undefined ? [b.intrinsic(instr, "js.value.undefined", [], element)] : []),
              ...range.instrs,
              ...indexSearch(b, `${method} index`, range.first, range.end, matches, stopped, direction),
              { kind: "binary", op: direction.within, lhs: stopped, rhs: range.end, result: hit, resultType: BOOLEAN },
              ...match.answer(b, instr, hit, stopped, s),
            ],
            (s) => match.miss(b, instr, s),
            r,
          ),
        ];
      };
    const onString = `Array.prototype.${method} on a String: the realm lacks its index properties`;
    return elements.receive(find, result, (r) => b.abort(instr, onString, r));
  };

/** Up from the relative index of fromIndex. */
const fromRelativeIndex: Range = (b, { instr, args }, length) => {
  const first = b.fresh();
  return { ...ascending(first, length), instrs: relativeIndex(b, instr, args[1], length, first) };
};

/**
 * Array.prototype.indexOf (§23.1.3.17), and (#8070) %TypedArray.prototype%.indexOf over `elementsOf`, from the relative
 * index of fromIndex.
 */
export const arrayIndexOf = elementSearch("indexOf", UP, fromRelativeIndex);

/** (#8122) Array.prototype.includes (§23.1.3.16) and %TypedArray.prototype%.includes over `elementsOf`. */
export const arrayIncludes = elementSearch("includes", UP, fromRelativeIndex, SAME_VALUE_ZERO);

/**
 * (#8100) Array.prototype.lastIndexOf (§23.1.3.20) over `elementsOf`, down from ToIntegerOrInfinity of fromIndex where
 * the call passes one, else from Infinity (`length - 1` either way): counted from `length` where negative (-Infinity
 * visits none), else at most `length - 1`.
 */
export const arrayLastIndexOf = elementSearch("lastIndexOf", DOWN, (b, call, length) => {
  const [passed, whole, zero, negative, first] = Array.from({ length: 5 }, b.fresh);
  const fromIndex = passedArgument(b, call, 1, passed);
  const last = descending(b, length);
  const fromEnd = (r: IrValueId): IrInstr[] => [
    { kind: "binary", op: "f64.add", lhs: length, rhs: whole, result: r, resultType: F64 },
  ];
  const atMostLast = (r: IrValueId): IrInstr[] => {
    const integer = b.fresh();
    return [...nonNegative(b, whole, integer), b.intrinsic(call.instr, "math.min", [integer, last.first], r)];
  };
  const instrs: IrInstr[] = [
    ...fromIndex.instrs,
    b.branch(
      passed,
      (r) => truncatedNumber(b, call.instr, fromIndex.value, r),
      (r) => [numberConst(Infinity, r)],
      whole,
      F64,
    ),
    ...last.instrs,
    numberConst(0, zero),
    { kind: "binary", op: "f64.lt", lhs: whole, rhs: zero, result: negative, resultType: BOOLEAN },
    b.branch(negative, fromEnd, atMostLast, first, F64),
  ];
  return { instrs, first, end: last.end };
});
