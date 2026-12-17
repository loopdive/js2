// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { indexKey, wherePositive, type ElementsOf } from "./dynamic-array-like.js";
import { descending, DOWN, indexSearch, passedArgument, UP, type Direction } from "./dynamic-index-loop.js";
import { nonNegative, relativeIndex, truncatedNumber } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, booleanConst, numberConst } from "./dynamic-value-types.js";

/** The search's first index, from its `length` (positive) and the call's fromIndex, and its end. */
type Range = (
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  length: IrValueId,
) => { readonly instrs: IrInstr[]; readonly first: IrValueId; readonly end: IrValueId };

/**
 * The first index of its range in `direction` whose element is present and strictly equal to the search element, else
 * -1; an empty receiver answers -1 before fromIndex is converted.
 */
const elementSearch =
  (method: string, direction: Direction, rangeOf: Range) =>
  (elementsOf: ElementsOf) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const {
      instr,
      args: [search],
    } = call;
    const elements = elementsOf(b, call, method);
    const notFound = (r: IrValueId): IrInstr[] => {
      const number = b.fresh();
      return [numberConst(-1, number), b.intrinsic(instr, "js.number.box", [number], r)];
    };
    const find =
      (object: IrValueId) =>
      (r: IrValueId): IrInstr[] => {
        const [length, stopped, hit] = Array.from({ length: 3 }, b.fresh);
        const range = rangeOf(b, call, length);
        const element = search ?? b.fresh();
        const matches = (index: IrValueId, found: IrValueId): IrInstr[] => {
          const [key, present] = [b.fresh(), b.fresh()];
          return [
            ...indexKey(b, index, key),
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
              b.branch(hit, (t) => [b.intrinsic(instr, "js.number.box", [stopped], t)], notFound, s, CARRIER),
            ],
            notFound,
            r,
          ),
        ];
      };
    const onString = `Array.prototype.${method} on a String: the realm lacks its index properties`;
    return elements.receive(find, result, (r) => b.abort(instr, onString, r));
  };

/**
 * Array.prototype.indexOf (§23.1.3.17), and (#8070) %TypedArray.prototype%.indexOf over `elementsOf`, from the relative
 * index of fromIndex.
 */
export const arrayIndexOf = elementSearch("indexOf", UP, (b, { instr, args }, length) => {
  const first = b.fresh();
  return { instrs: relativeIndex(b, instr, args[1], length, first), first, end: length };
});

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
