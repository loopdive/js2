// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8122) Array.prototype.sort (§23.1.3.30) and %TypedArray.prototype%.sort (§23.2.3.29), one algorithm over
 * `elementsOf`: IsCallable of comparefn first, the receiver step and its length, SortIndexedProperties (the elements
 * into a list, {@link mergeSort} of it), then each sorted value Set back from index 0. The two differ in their
 * {@link SortOrder}: an Array's holes are skipped (and deleted after the sorted values), a TypedArray has none.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import {
  appendAt,
  deleteOrThrow,
  emptyArray,
  getIndex,
  indexKey,
  presentElement,
  setOrThrow,
  STRING_ELEMENTS,
  type ElementsOf,
} from "./dynamic-array-like.js";
import { INDEX, indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { mergeSort, type SortAfter } from "./dynamic-merge-sort.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { i32Const } from "./dynamic-value-chains.js";
import { holdsFamily } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, booleanConst, booleanOf, carried, numberConst } from "./dynamic-value-types.js";

const METHOD = "sort";

/** What tells the two sorts apart. */
interface SortOrder {
  /** SortIndexedProperties' `holes`: skip-holes (HasProperty first) or read-through-holes. */
  readonly skipsHoles: boolean;
  /** The order without a comparefn. */
  readonly byDefault: (b: ObjectStaticBuilders, instr: IrInstr) => SortAfter;
  /** The order around `compared` (the default's or comparefn's), where the comparison takes a step before either. */
  readonly around?: (b: ObjectStaticBuilders, instr: IrInstr, compared: SortAfter) => SortAfter;
}

/**
 * The sort of `order` over `elementsOf`: comparefn is `undefined` (or absent) or callable, else the TypeError before
 * the receiver step.
 */
const sortOf =
  (elementsOf: ElementsOf, order: SortOrder) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const {
      instr,
      args: [comparefn],
    } = call;
    const elements = elementsOf(b, call, METHOD);
    const sorted = (compared: SortAfter) => (object: IrValueId) => (r: IrValueId) => {
      const length = b.fresh();
      const after = order.around ? order.around(b, instr, compared) : compared;
      return [
        ...elements.length(object, length),
        ...sortElements(b, instr, order, object, length, after),
        carried(object, r),
      ];
    };
    const byDefault = order.byDefault(b, instr);
    if (comparefn === undefined) return elements.receive(sorted(byDefault), result, STRING_ELEMENTS);
    const absent = b.holds(instr, comparefn, ["undefined"]);
    const callable = b.holds(instr, comparefn, ["function"]);
    const valid = b.fresh();
    const compared: SortAfter = (x, y, after) => [
      b.branch(
        absent.cond,
        (r) => byDefault(x, y, r),
        (r) => byComparefn(b, instr, comparefn, x, y, r),
        after,
        BOOLEAN,
      ),
    ];
    return [
      ...absent.instrs,
      ...callable.instrs,
      booleanOf("i32.or", absent.cond, callable.cond, valid),
      b.branch(
        valid,
        (r) => elements.receive(sorted(compared), r, STRING_ELEMENTS),
        (r) => typeErrorAnswer(b, instr, "The comparison function must be either a function or undefined", r),
        result,
        CARRIER,
      ),
    ];
  };

/** SortIndexedProperties of the `length` elements of `object`, then the sorted values Set back (steps 5-9). */
function sortElements(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  order: SortOrder,
  object: IrValueId,
  length: IrValueId,
  after: SortAfter,
): IrInstr[] {
  const [list, zero, count, sorted] = Array.from({ length: 4 }, b.fresh);
  const listed = b.slot(`${METHOD} item count`, INDEX);
  const append = (value: IrValueId): IrInstr[] => appendAt(b, listed, list, value);
  const collect = (index: IrValueId): IrInstr[] => {
    const key = b.fresh();
    if (order.skipsHoles) return [...indexKey(b, index, key), ...presentElement(b, object, key, append)];
    const value = b.fresh();
    return [...getIndex(b, object, index, value), ...append(value)];
  };
  const writeBack = (index: IrValueId): IrInstr[] => {
    const [key, value] = [b.fresh(), b.fresh()];
    return [
      ...indexKey(b, index, key),
      ...getIndex(b, sorted, index, value),
      ...setOrThrow(b, METHOD, object, key, value),
    ];
  };
  const removeHole = (index: IrValueId): IrInstr[] => {
    const key = b.fresh();
    return [...indexKey(b, index, key), ...deleteOrThrow(b, METHOD, object, key)];
  };
  return [
    ...emptyArray(b, list),
    numberConst(0, zero),
    writeSlot(listed, zero),
    ...indexLoop(b, `${METHOD} read index`, zero, length, collect),
    readSlot(listed, count),
    ...mergeSort(b, instr, list, count, after, sorted),
    ...indexLoop(b, `${METHOD} write index`, zero, count, writeBack),
    ...(order.skipsHoles ? indexLoop(b, `${METHOD} hole index`, count, length, removeHole) : []),
  ];
}

/** comparefn's order: ToNumber of its answer for `x` and `y` (with `this` undefined) above +0; NaN is not. */
function byComparefn(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  comparefn: IrValueId,
  x: IrValueId,
  y: IrValueId,
  after: IrValueId,
): IrInstr[] {
  const [self, answer, number, zero] = Array.from({ length: 4 }, b.fresh);
  return [
    b.intrinsic(instr, "js.value.undefined", [], self),
    ...callbackCall(b, instr, "Array", comparefn, self, [x, y], answer),
    ...b.toNumber(instr, answer, number),
    numberConst(0, zero),
    { kind: "binary", op: "f64.gt", lhs: number, rhs: zero, result: after, resultType: BOOLEAN },
  ];
}

/**
 * CompareArrayElements (§23.1.3.30.2): `undefined` sorts after every other value and among its kind keeps its place;
 * by default the rest compare as their ToString, by code units.
 */
const ARRAY_ORDER: SortOrder = {
  skipsHoles: true,
  byDefault: (b, instr) => (x, y, after) => {
    const [xString, yString, sign, zero] = Array.from({ length: 4 }, b.fresh);
    return [
      ...b.stringOf(instr, x, xString),
      ...b.stringOf(instr, y, yString),
      b.intrinsic(instr, "js.value.string_compare", [xString, yString], sign),
      i32Const(0, zero),
      { kind: "binary", op: "i32.gt_s", lhs: sign, rhs: zero, result: after, resultType: BOOLEAN },
    ];
  },
  around: (b, instr, compared) => (x, y, after) => {
    const [xUndefined, yUndefined] = [b.holds(instr, x, ["undefined"]), b.holds(instr, y, ["undefined"])];
    const definedX = (r: IrValueId): IrInstr[] => [
      b.branch(
        yUndefined.cond,
        (s) => [booleanConst(false, s)],
        (s) => compared(x, y, s),
        r,
        BOOLEAN,
      ),
    ];
    const undefinedX = (r: IrValueId): IrInstr[] => [
      { kind: "unary", op: "i32.eqz", rand: yUndefined.cond, result: r, resultType: BOOLEAN },
    ];
    return [
      ...xUndefined.instrs,
      ...yUndefined.instrs,
      b.branch(xUndefined.cond, undefinedX, definedX, after, BOOLEAN),
    ];
  },
};

/**
 * CompareTypedArrayElements (§23.2.4.7): by default numeric, NaN after every other Number and -0 before +0, as
 * `x > y`, or `x` NaN and `y` not, or `x` equal to `y` with `1 / x > 1 / y` (only +0 after -0). (#8653) Two BigInts
 * have no comparison yet: the run-time abort.
 */
const TYPED_ARRAY_ORDER: SortOrder = {
  skipsHoles: false,
  byDefault: (b, instr) => {
    const numeric = numericOrder(b, instr);
    if (!holdsFamily(b.program, "bigintArray")) return numeric;
    return (x, y, after) => {
      const bigint = b.fresh();
      return [
        ...b.anyKind(instr, ["bigint"], x, bigint),
        b.branch(
          bigint,
          (r) => b.abortAs(instr, "%TypedArray%.prototype.sort of BigInts without a comparator", r, BOOLEAN),
          (r) => numeric(x, y, r),
          after,
          BOOLEAN,
        ),
      ];
    };
  },
};

/** The default order of two Number elements. */
const numericOrder =
  (b: ObjectStaticBuilders, instr: IrInstr): SortAfter =>
  (x, y, after) => {
    const [nx, ny, greater, xNaN, yNaN, yNumber, nanAfter, equal, one, xInverse, yInverse, inverseGreater] = Array.from(
      { length: 12 },
      b.fresh,
    );
    const [signAfter, either] = [b.fresh(), b.fresh()];
    return [
      b.intrinsic(instr, "js.number.unbox", [x], nx),
      b.intrinsic(instr, "js.number.unbox", [y], ny),
      { kind: "binary", op: "f64.gt", lhs: nx, rhs: ny, result: greater, resultType: BOOLEAN },
      { kind: "binary", op: "f64.ne", lhs: nx, rhs: nx, result: xNaN, resultType: BOOLEAN },
      { kind: "binary", op: "f64.ne", lhs: ny, rhs: ny, result: yNaN, resultType: BOOLEAN },
      { kind: "unary", op: "i32.eqz", rand: yNaN, result: yNumber, resultType: BOOLEAN },
      booleanOf("i32.and", xNaN, yNumber, nanAfter),
      booleanOf("f64.eq", nx, ny, equal),
      numberConst(1, one),
      { kind: "binary", op: "f64.div", lhs: one, rhs: nx, result: xInverse, resultType: F64 },
      { kind: "binary", op: "f64.div", lhs: one, rhs: ny, result: yInverse, resultType: F64 },
      { kind: "binary", op: "f64.gt", lhs: xInverse, rhs: yInverse, result: inverseGreater, resultType: BOOLEAN },
      booleanOf("i32.and", equal, inverseGreater, signAfter),
      booleanOf("i32.or", greater, nanAfter, either),
      booleanOf("i32.or", either, signAfter, after),
    ];
  };

/** Array.prototype.sort over any array-like. */
export const arraySort = (elementsOf: ElementsOf) => sortOf(elementsOf, ARRAY_ORDER);

/** %TypedArray.prototype%.sort over a validated TypedArray's elements. */
export const typedArraySort = (elementsOf: ElementsOf) => sortOf(elementsOf, TYPED_ARRAY_ORDER);
