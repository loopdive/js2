// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8122) Array.prototype.sort (§23.1.3.30) and %TypedArray.prototype%.sort (§23.2.3.29), one algorithm over
 * `elementsOf`: IsCallable of comparefn first, the receiver step and its length, SortIndexedProperties (the elements
 * into a list, {@link mergeSort} of it), then each sorted value Set back from index 0. The two differ in their
 * {@link SortOrder}: an Array's holes are skipped (and deleted after the sorted values), a TypedArray has none. (#8580)
 * toSorted (§23.1.3.34, #9198: §23.2.3.33) is the same algorithm that answers a sorted copy ({@link Placing}).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import {
  appendAt,
  arrayLikeElements,
  deleteOrThrow,
  emptyArray,
  presentElement,
  setOrThrow,
  typedArrayElements,
  type ElementsOf,
} from "./dynamic-array-like.js";
import { getIndex } from "./dynamic-index-operations.js";
import { INDEX, indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { mergeSort, type SortAfter } from "./dynamic-merge-sort.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { BIGINT } from "./dynamic-operand-kinds.js";
import { callbackCall, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { allocated, copyElements, ofSameType } from "./dynamic-typed-array-elements.js";
import { type Arm, i32Const } from "./dynamic-value-chains.js";
import { holdsFamily } from "./dynamic-value-kinds.js";
import {
  BOOLEAN,
  CARRIER,
  F64,
  booleanConst,
  booleanOf,
  carried,
  numberConst,
  statementIf,
} from "./dynamic-value-types.js";

/** What tells the two sorts apart. */
interface SortOrder {
  /** SortIndexedProperties' `holes`: skip-holes (HasProperty first) or read-through-holes. */
  readonly skipsHoles: boolean;
  /** The order without a comparefn. */
  readonly byDefault: (b: ObjectStaticBuilders, instr: IrInstr) => SortAfter;
  /** The order around `compared` (the default's or comparefn's), where the comparison takes a step before either. */
  readonly around?: (b: ObjectStaticBuilders, instr: IrInstr, compared: SortAfter) => SortAfter;
}

/** The answer of a sort by `after` of the `length` elements of `object`. */
type Placing = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  order: SortOrder,
  object: IrValueId,
  length: IrValueId,
  after: SortAfter,
) => Arm;

/**
 * The sort `method` of `order` over `elementsOf`, answered by `placing`: comparefn is `undefined` (or absent) or
 * callable, else the TypeError before the receiver step.
 */
const sortOf =
  (method: string, elementsOf: ElementsOf, order: SortOrder, placing: Placing) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const {
      instr,
      args: [comparefn],
    } = call;
    const elements = elementsOf(b, call, method);
    const sorted = (compared: SortAfter) => (object: IrValueId) => (r: IrValueId) => {
      const length = b.fresh();
      const after = order.around ? order.around(b, instr, compared) : compared;
      return [...elements.length(object, length), ...placing(b, instr, order, object, length, after)(r)];
    };
    const byDefault = order.byDefault(b, instr);
    if (comparefn === undefined) return elements.receive(sorted(byDefault), result);
    const absent = b.holds(instr, comparefn, ["undefined"]);
    const callable = b.callable(instr, comparefn);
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
        (r) => elements.receive(sorted(compared), r),
        (r) => typeErrorAnswer(b, instr, "The comparison function must be either a function or undefined", r),
        result,
        CARRIER,
      ),
    ];
  };

/**
 * SortIndexedProperties (§23.1.3.30.1) of the `length` elements of `object`, collected into the new Array `list`: the
 * `count` values in order, in the Array `sorted`, and the index `zero`.
 */
function sortedElements(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  order: SortOrder,
  object: IrValueId,
  length: IrValueId,
  after: SortAfter,
  list: IrValueId,
) {
  const [zero, count, sorted] = [b.fresh(), b.fresh(), b.fresh()];
  const listed = b.slot("sort item count", INDEX);
  const append = (value: IrValueId): IrInstr[] => appendAt(b, listed, list, value);
  const collect = (index: IrValueId): IrInstr[] => {
    if (order.skipsHoles) return presentElement(b, object, index, append);
    const value = b.fresh();
    return [...getIndex(b, object, index, value), ...append(value)];
  };
  const instrs: IrInstr[] = [
    numberConst(0, zero),
    writeSlot(listed, zero),
    ...indexLoop(b, "sort read index", zero, length, collect),
    readSlot(listed, count),
    ...mergeSort(b, instr, list, count, after, sorted),
  ];
  return { zero, count, sorted, instrs };
}

/** sort's answer: `object`, with the sorted values Set back. One value alone is neither read nor written (step 4). */
const inPlace: Placing = (b, instr, order, object, length, after) => (r) => {
  const [list, one, several] = [b.fresh(), b.fresh(), b.fresh()];
  const { zero, count, sorted, instrs } = sortedElements(b, instr, order, object, length, after, list);
  const writeBack = (index: IrValueId): IrInstr[] => {
    const value = b.fresh();
    return [...getIndex(b, sorted, index, value), ...setOrThrow(b, "sort", object, index, value)];
  };
  const removeHole = (index: IrValueId): IrInstr[] => deleteOrThrow(b, "sort", object, index);
  return [
    numberConst(1, one),
    booleanOf("f64.lt", one, length, several),
    statementIf(several, [
      ...emptyArray(b, list),
      ...instrs,
      ...indexLoop(b, "sort write index", zero, count, writeBack),
      ...(order.skipsHoles ? indexLoop(b, "sort hole index", count, length, removeHole) : []),
    ]),
    carried(object, r),
  ];
};

/**
 * (#8580) Array.prototype.toSorted's answer: the sorted list itself. ArrayCreate(`length`) (step 4) makes the list, so
 * its RangeError precedes every read, and every index is present.
 */
const inCopy: Placing = (b, instr, order, object, length, after) => (r) => {
  const list = b.fresh();
  const { sorted, instrs } = sortedElements(b, instr, order, object, length, after, list);
  return [realmCall("js.object.create-array", [length], list), ...instrs, carried(sorted, r)];
};

/**
 * (#9198) %TypedArray%.prototype.toSorted's answer: a new TypedArray of the receiver's element type (step 4, whose
 * RangeError precedes every read) with the sorted values Set.
 */
const inSameType: Placing = (b, instr, order, object, length, after) => (r) => {
  const [copy, list] = [b.fresh(), b.fresh()];
  const { zero, count, sorted, instrs } = sortedElements(b, instr, order, object, length, after, list);
  return [
    ...ofSameType(b, object, allocated(length))(copy),
    ...emptyArray(b, list),
    ...instrs,
    ...copyElements(b, instr, "toSorted write index", sorted, [zero, count], copy, zero),
    carried(copy, r),
  ];
};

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
 * `x > y`, or `x` NaN and `y` not, or `x` equal to `y` with `1 / x > 1 / y` (only +0 after -0). (#8994) Two BigInts
 * compare exactly: beside a BigInt stands another, since only a BigInt array holds one.
 */
const TYPED_ARRAY_ORDER: SortOrder = {
  skipsHoles: false,
  byDefault: (b, instr) => {
    const numeric = numericOrder(b, instr);
    if (!holdsFamily(b.program, "bigintArray")) return numeric;
    return (x, y, after) => {
      const [bigint, order, zero] = [b.fresh(), b.fresh(), b.fresh()];
      const bigintAfter: Arm = (r) => [
        realmCall("js.object.bigint-compare", [x, y], order),
        numberConst(0, zero),
        booleanOf("f64.lt", zero, order, r),
      ];
      return [
        ...b.anyKind(instr, BIGINT, x, bigint),
        b.branch(bigint, bigintAfter, (r) => numeric(x, y, r), after, BOOLEAN),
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
export const arraySort = (elementsOf: ElementsOf) => sortOf("sort", elementsOf, ARRAY_ORDER, inPlace);

/** (#8580) Array.prototype.toSorted: a hole is the value its Get answers. */
export const arrayToSorted = sortOf("toSorted", arrayLikeElements, { ...ARRAY_ORDER, skipsHoles: false }, inCopy);

/** %TypedArray.prototype%.sort over a validated TypedArray's elements. */
export const typedArraySort = (elementsOf: ElementsOf) => sortOf("sort", elementsOf, TYPED_ARRAY_ORDER, inPlace);

/** (#9198) %TypedArray.prototype%.toSorted over a validated TypedArray's elements. */
export const typedArrayToSorted = sortOf("toSorted", typedArrayElements, TYPED_ARRAY_ORDER, inSameType);
