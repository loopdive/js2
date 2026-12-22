// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8540) §25.4 The Atomics functions, as algorithms of the realm's plain object (`REALM_OBJECT_ALGORITHMS`,
 * `dynamic-prototype-methods.ts`), over the contracts the TypedArrays have. A program of the Prepared path is one
 * agent: nothing runs between an element's Get and its Set, so the specification's steps are atomic as they stand.
 *
 * Every function validates its TypedArray and its index first ({@link onIntegerTypedArray}, {@link atAtomicIndex}),
 * then converts its operands, then tests the bounds once more, as a conversion may have detached the buffer.
 */
import type { IrBinop, IrInstr, IrValueId } from "../core/nodes.js";
import { ATOMICS_METHODS, type AtomicsMethod } from "../../shared/contracts/atomics-methods.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { REALM_BRAND, TYPED_ARRAY_CONSTRUCTORS, type TypedArrayConstructor } from "./builtin-prototype-keys.js";
import { arrayLength, getIndex, requireInBounds } from "./dynamic-array-like.js";
import { toIndex } from "./dynamic-buffer.js";
import { branded, requireBrand } from "./dynamic-builtin-methods.js";
import { truncatedNumber } from "./dynamic-number-steps.js";
import { paddedArguments, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorAnswer, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { boxedBoolean, i32Const, type Arm } from "./dynamic-value-chains.js";
import { CARRIER, F64, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";

type Algorithm = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];
/** A validated element: its TypedArray, that one's element type (an i32) and the element's index (a Number). */
interface AtomicElement {
  readonly instr: IrInstr;
  readonly typedArray: IrValueId;
  readonly type: IrValueId;
  readonly index: IrValueId;
}

const BYTE_ELEMENTS: readonly TypedArrayConstructor[] = ["Int8Array", "Uint8Array"];
const HALF_ELEMENTS: readonly TypedArrayConstructor[] = ["Int16Array", "Uint16Array"];
const WAITABLE_ELEMENTS: readonly TypedArrayConstructor[] = ["Int32Array"];
const INTEGER_ELEMENTS = [...BYTE_ELEMENTS, ...HALF_ELEMENTS, ...WAITABLE_ELEMENTS, "Uint32Array"] as const;

/** Whether any of `tests` (at least one) holds, into the Boolean `result`. */
const anyOf = (b: ObjectStaticBuilders, tests: readonly Arm[]): Arm =>
  tests.reduce((any, next) => (r) => {
    const [before, last] = [b.fresh(), b.fresh()];
    return [...any(before), ...next(last), booleanOf("i32.or", before, last, r)];
  });

/** Whether the element type `type` is one of `names`. */
const isElementType = (b: ObjectStaticBuilders, type: IrValueId, names: readonly TypedArrayConstructor[]): Arm =>
  anyOf(
    b,
    names.map((name) => (r) => {
      const code = b.fresh();
      return [i32Const(TYPED_ARRAY_CONSTRUCTORS.indexOf(name), code), booleanOf("i32.eq", type, code, r)];
    }),
  );

/**
 * ValidateIntegerTypedArray (§25.4.3.1) of `typedArray` for the function `name`, then `whole` of its element type:
 * one of `elements`, else the TypeError.
 */
function onIntegerTypedArray(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: AtomicsMethod,
  typedArray: IrValueId,
  elements: readonly TypedArrayConstructor[],
  whole: (type: IrValueId) => Arm,
): Arm {
  const message = `Atomics.${name} called on a value that is no ${elements.join(", ")}`;
  const typed: Arm = (r) => {
    const [type, valid] = [b.fresh(), b.fresh()];
    return [
      ...requireInBounds(b, typedArray),
      realmCall("js.object.typed-array-element", [typedArray], type),
      ...isElementType(b, type, elements)(valid),
      b.branch(valid, whole(type), (s) => typeErrorAnswer(b, instr, message, s), r, CARRIER),
    ];
  };
  return (r) =>
    requireBrand(b, instr, typedArray, b.kinds.kindsOf(typedArray), REALM_BRAND.typedArray, message, typed, r);
}

/** ValidateAtomicAccess (§25.4.3.2): ToIndex of `requested`, then `whole` of an index below the length read before it. */
function atAtomicIndex(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  typedArray: IrValueId,
  requested: IrValueId,
  whole: (index: IrValueId) => Arm,
): Arm {
  return (r) => {
    const [length, index, within] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      arrayLength(typedArray, length),
      ...toIndex(b, instr, requested, index),
      booleanOf("f64.lt", index, length, within),
      b.branch(within, whole(index), (s) => rangeErrorAnswer(b, instr, "Invalid atomic access index", s), r, CARRIER),
    ];
  };
}

/** The function `name`: `steps` over the element its first two arguments name and the arguments after them. */
const onElement =
  (
    name: AtomicsMethod,
    steps: (
      b: ObjectStaticBuilders,
      element: AtomicElement,
      operands: readonly IrValueId[],
      result: IrValueId,
    ) => IrInstr[],
    elements: readonly TypedArrayConstructor[] = INTEGER_ELEMENTS,
  ): Algorithm =>
  (b, { instr, args }, result) => {
    const padded = paddedArguments(b, instr, args, ATOMICS_METHODS[name].length);
    const [typedArray, requested, ...operands] = padded.values as [IrValueId, IrValueId, ...IrValueId[]];
    return [
      ...padded.instrs,
      ...onIntegerTypedArray(b, instr, name, typedArray, elements, (type) =>
        atAtomicIndex(
          b,
          instr,
          typedArray,
          requested,
          (index) => (r) => steps(b, { instr, typedArray, type, index }, operands, r),
        ),
      )(result),
    ];
  };

/** ToInt32 of the Number `number`. */
const toInt32 = (b: ObjectStaticBuilders, number: IrValueId, result: IrValueId): IrInstr[] => {
  const zero = b.fresh();
  return [numberConst(0, zero), numeric("js.bitor", number, zero, result)];
};
const numeric = (op: IrBinop, lhs: IrValueId, rhs: IrValueId, result: IrValueId): IrInstr => ({
  kind: "binary",
  op,
  lhs,
  rhs,
  result,
  resultType: F64,
});

/** The element's value as the carrier value `value` and as the Number `number`. */
const readElement = (
  b: ObjectStaticBuilders,
  { instr, typedArray, index }: AtomicElement,
  value: IrValueId,
  number: IrValueId,
): IrInstr[] => {
  b.kinds.learn(value, ["number"]);
  return [...getIndex(b, typedArray, index, value), ...b.toNumber(instr, value, number)];
};
/** Writes the Number `number`, whose conversion to the element type is modulo its width. */
const writeElement = ({ typedArray, index }: AtomicElement, number: IrValueId): IrInstr =>
  realmCall("js.object.typed-array-set", [typedArray, index, number]);

/**
 * AtomicReadModifyWrite (§25.4.3.17): the old value is the answer, and `combine` of it and the operand is written,
 * or the operand alone. Its ToInt32 stands for ToIntegerOrInfinity, as only the bits of the element's width count.
 */
const readModifyWrite = (name: AtomicsMethod, combine?: IrBinop): Algorithm =>
  onElement(name, (b, element, [value], result) => {
    const [number, operand, old, oldNumber, combined] = Array.from({ length: 5 }, b.fresh);
    return [
      ...b.toNumber(element.instr, value!, number!),
      ...toInt32(b, number!, operand!),
      ...requireInBounds(b, element.typedArray),
      ...readElement(b, element, old!, oldNumber!),
      ...(combine === undefined ? [] : [numeric(combine, oldNumber!, operand!, combined!)]),
      writeElement(element, combine === undefined ? operand! : combined!),
      carried(old!, result),
    ];
  });

/** The bits of an element of the type `type`, as a mask of ToInt32's. */
function elementMask(b: ObjectStaticBuilders, type: IrValueId, result: IrValueId): IrInstr[] {
  const [byte, half, byteMask, halfMask, wordMask, wider] = Array.from({ length: 6 }, b.fresh);
  return [
    ...isElementType(b, type, BYTE_ELEMENTS)(byte!),
    ...isElementType(b, type, HALF_ELEMENTS)(half!),
    numberConst(0xff, byteMask!),
    numberConst(0xffff, halfMask!),
    numberConst(-1, wordMask!),
    { kind: "select", condition: half!, whenTrue: halfMask!, whenFalse: wordMask!, result: wider!, resultType: F64 },
    { kind: "select", condition: byte!, whenTrue: byteMask!, whenFalse: wider!, result, resultType: F64 },
  ];
}

/** §25.4.6: the replacement is written where the element's bits are those of `expected` converted to its type. */
const compareExchange = onElement("compareExchange", (b, element, [expected, replacement], result) => {
  const [expectedNumber, replacementNumber, old, oldNumber] = Array.from({ length: 4 }, b.fresh);
  const [difference, mask, differing, zero, same] = Array.from({ length: 5 }, b.fresh);
  return [
    ...b.toNumber(element.instr, expected!, expectedNumber!),
    ...b.toNumber(element.instr, replacement!, replacementNumber!),
    ...requireInBounds(b, element.typedArray),
    ...readElement(b, element, old!, oldNumber!),
    numeric("js.bitxor", oldNumber!, expectedNumber!, difference!),
    ...elementMask(b, element.type, mask!),
    numeric("js.bitand", difference!, mask!, differing!),
    numberConst(0, zero!),
    booleanOf("f64.eq", differing!, zero!, same!),
    statementIf(same!, [writeElement(element, replacementNumber!)]),
    carried(old!, result),
  ];
});

/** §25.4.8: whether a lock-free operation of `size` bytes exists; each element size has one. */
const isLockFree: Algorithm = (b, { instr, args }, result) => {
  const padded = paddedArguments(b, instr, args, ATOMICS_METHODS.isLockFree.length);
  const size = b.fresh();
  const sizes = [1, 2, 4, 8].map(
    (bytes): Arm =>
      (r) => {
        const constant = b.fresh();
        return [numberConst(bytes, constant), booleanOf("f64.eq", size, constant, r)];
      },
  );
  return [
    ...padded.instrs,
    ...truncatedNumber(b, instr, padded.values[0]!, size),
    ...boxedBoolean(b, instr, anyOf(b, sizes), result),
  ];
};

/** §25.4.9. */
const load = onElement("load", (b, element, _, result) => [
  ...requireInBounds(b, element.typedArray),
  ...getIndex(b, element.typedArray, element.index, result),
]);

/** §25.4.11: the answer is ToIntegerOrInfinity of the value, not the element it became. */
const store = onElement("store", (b, element, [value], result) => {
  const [whole, isNumber, zero, positive, integer] = Array.from({ length: 5 }, b.fresh);
  return [
    ...truncatedNumber(b, element.instr, value!, whole!),
    // NaN is 0, and -0 + 0 is 0.
    booleanOf("f64.eq", whole!, whole!, isNumber!),
    numberConst(0, zero!),
    numeric("f64.add", whole!, zero!, positive!),
    { kind: "select", condition: isNumber!, whenTrue: positive!, whenFalse: zero!, result: integer!, resultType: F64 },
    ...requireInBounds(b, element.typedArray),
    writeElement(element, integer!),
    b.intrinsic(element.instr, "js.number.box", [integer!], result),
  ];
});

/** The string `text` as a carrier value. */
const answered =
  (b: ObjectStaticBuilders, text: string): Arm =>
  (r) => {
    const string = b.fresh();
    return [b.text(text, string), carried(string, r)];
  };

/**
 * DoWait (§25.4.3.14) of the program's one agent, which nothing can notify. Where the element is the expected value, a
 * finite timeout passes unseen, as the realm's clock stands still (`dynamic-date.ts`), and a wait without one never
 * ends: the run-time abort.
 */
const wait: Algorithm = (b, { instr, args }, result) => {
  const padded = paddedArguments(b, instr, args, ATOMICS_METHODS.wait.length);
  const [typedArray, requested, value, timeout] = padded.values as [IrValueId, IrValueId, IrValueId, IrValueId];
  const suspend =
    (type: IrValueId) =>
    (index: IrValueId): Arm =>
    (r) => {
      const element: AtomicElement = { instr, typedArray, type, index };
      const [number, expected, limit, old, oldNumber, equal] = Array.from({ length: 6 }, b.fresh);
      const timed: Arm = (s) => {
        const [infinity, finite] = [b.fresh(), b.fresh()];
        return [
          numberConst(Infinity, infinity),
          // NaN, an absent timeout's too, is no limit.
          booleanOf("f64.lt", limit!, infinity, finite),
          b.branch(
            finite,
            answered(b, "timed-out"),
            (t) => b.abort(instr, "Atomics.wait without a timeout, which no other agent ends", t),
            s,
            CARRIER,
          ),
        ];
      };
      return [
        ...b.toNumber(instr, value, number!),
        ...toInt32(b, number!, expected!),
        ...b.toNumber(instr, timeout, limit!),
        ...readElement(b, element, old!, oldNumber!),
        booleanOf("f64.eq", oldNumber!, expected!, equal!),
        b.branch(equal!, timed, answered(b, "not-equal"), r, CARRIER),
      ];
    };
  const onShared =
    (type: IrValueId): Arm =>
    (r) => {
      const buffer = b.fresh();
      return [
        realmCall("js.object.typed-array-buffer", [typedArray], buffer),
        ...branded(
          b,
          buffer,
          REALM_BRAND.sharedArrayBuffer,
          atAtomicIndex(b, instr, typedArray, requested, suspend(type)),
          (s) => typeErrorAnswer(b, instr, "Atomics.wait called on a TypedArray over no SharedArrayBuffer", s),
        )(r),
      ];
    };
  return [...padded.instrs, ...onIntegerTypedArray(b, instr, "wait", typedArray, WAITABLE_ELEMENTS, onShared)(result)];
};

/** §25.4.15: the count's conversion is all a program sees of it, as no agent waits. */
const notify = onElement(
  "notify",
  (b, { instr }, [count], result) => {
    const [number, none] = [b.fresh(), b.fresh()];
    return [
      ...b.toNumber(instr, count!, number),
      numberConst(0, none),
      b.intrinsic(instr, "js.number.box", [none], result),
    ];
  },
  WAITABLE_ELEMENTS,
);

/** The functions of the Atomics object, by name. */
export const ATOMICS_ALGORITHMS: Readonly<Record<AtomicsMethod, Algorithm>> = {
  add: readModifyWrite("add", "f64.add"),
  and: readModifyWrite("and", "js.bitand"),
  compareExchange,
  exchange: readModifyWrite("exchange"),
  isLockFree,
  load,
  notify,
  or: readModifyWrite("or", "js.bitor"),
  store,
  sub: readModifyWrite("sub", "f64.sub"),
  wait,
  xor: readModifyWrite("xor", "js.bitxor"),
};
