// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8540) §25.4 The Atomics functions, as algorithms of the realm's plain object (`REALM_OBJECT_ALGORITHMS`,
 * `dynamic-prototype-methods.ts`), over the contracts the TypedArrays have. A program of the Prepared path is one
 * agent: nothing runs between an element's Get and its Set, so the specification's steps are atomic as they stand.
 *
 * Every function on an element validates its TypedArray and its index first ({@link onIntegerTypedArray},
 * {@link atAtomicIndex}), then converts its operands. The ones that write, and `load`, then test the bounds once more,
 * as a conversion may have detached the buffer; `wait` and (#8846) `waitAsync` take only a shared buffer, which none
 * detaches. Their waiters are `dynamic-agent-waiters.ts`'.
 */
import type { IrBinop, IrInstr, IrValueId } from "../core/nodes.js";
import { ATOMICS_METHODS, type AtomicsMethod } from "../../shared/contracts/atomics-methods.js";
import type { Algorithm } from "./builtin-method-algorithms.js";
import { REALM_BRAND, TYPED_ARRAY_CONSTRUCTORS, type TypedArrayConstructor } from "./builtin-prototype-keys.js";
import { arrayLength, requireInBounds } from "./dynamic-array-like.js";
import { toIndex } from "./dynamic-buffer.js";
import { getIndex } from "./dynamic-index-operations.js";
import { branded, requireBrand } from "./dynamic-builtin-methods.js";
import {
  addWaiter,
  asyncResult,
  mayHoldWaiters,
  notifyWaiters,
  passTime,
  type WaitedElement,
} from "./dynamic-agent-waiters.js";
import { integerOrInfinity, nonNegative, truncatedNumber } from "./dynamic-number-steps.js";
import { paddedArguments, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeError, rangeErrorAnswer, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { whereBigIntElement } from "./dynamic-typed-array-content.js";
import { boxedBoolean, i32Const, type Arm } from "./dynamic-value-chains.js";
import { CARRIER, F64, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";

/** A validated element: its TypedArray and its index there (a Number). */
interface AtomicElement {
  readonly instr: IrInstr;
  readonly typedArray: IrValueId;
  readonly index: IrValueId;
}
/** An element with its TypedArray's element type (an i32). */
interface TypedAtomicElement extends AtomicElement {
  readonly type: IrValueId;
}

const BYTE_ELEMENTS: readonly TypedArrayConstructor[] = ["Int8Array", "Uint8Array"];
const HALF_ELEMENTS: readonly TypedArrayConstructor[] = ["Int16Array", "Uint16Array"];
const WAITABLE_ELEMENTS: readonly TypedArrayConstructor[] = ["Int32Array"];
const INTEGER_ELEMENTS = [...BYTE_ELEMENTS, ...HALF_ELEMENTS, ...WAITABLE_ELEMENTS, "Uint32Array"] as const;

const ATOMIC_INDEX_MESSAGE = "Invalid atomic access index";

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
 * one of `elements`, else the TypeError. (#8653) A BigInt element, whose arithmetic these steps lack, aborts by name.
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
    const unlisted = whereBigIntElement(
      b,
      type,
      (s) => b.abort(instr, `Atomics.${name} of a BigInt element`, s),
      (s) => typeErrorAnswer(b, instr, message, s),
    );
    return [
      ...requireInBounds(b, typedArray),
      realmCall("js.object.typed-array-element", [typedArray], type),
      ...isElementType(b, type, elements)(valid),
      b.branch(valid, whole(type), unlisted, r, CARRIER),
    ];
  };
  return (r) =>
    requireBrand(b, instr, typedArray, b.kinds.kindsOf(typedArray), REALM_BRAND.typedArray, message, typed, r);
}

/** ValidateAtomicAccess (§25.4.3.2): ToIndex of `requested`, then `whole` of it below the length read before it. */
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
      b.branch(within, whole(index), (s) => rangeErrorAnswer(b, instr, ATOMIC_INDEX_MESSAGE, s), r, CARRIER),
    ];
  };
}

/**
 * RevalidateAtomicAccess (§25.4.3.4) after the operands' conversions, which may have detached the buffer or, (#8692)
 * where one may be resizable, shrunk it below the element, for which the specification has a RangeError and V8 a
 * TypeError.
 */
function revalidate(b: ObjectStaticBuilders, { typedArray, index }: AtomicElement): IrInstr[] {
  const inBounds = requireInBounds(b, typedArray);
  if (!b.program.objects.resizableBuffers) return inBounds;
  const [length, within] = [b.fresh(), b.fresh()];
  return [
    ...inBounds,
    arrayLength(typedArray, length),
    booleanOf("f64.lt", index, length, within),
    statementIf(within, [], rangeError({ ...b, carrier: CARRIER }, ATOMIC_INDEX_MESSAGE)),
  ];
}

/** The function `name`: `steps` over the element its first two arguments name and the arguments after them. */
const onElement =
  (
    name: AtomicsMethod,
    steps: (
      b: ObjectStaticBuilders,
      element: TypedAtomicElement,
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
    const [number, operand, old, oldNumber] = Array.from({ length: 4 }, b.fresh);
    const written = combine === undefined ? operand! : b.fresh();
    return [
      ...b.toNumber(element.instr, value!, number!),
      ...toInt32(b, number!, operand!),
      ...revalidate(b, element),
      ...readElement(b, element, old!, oldNumber!),
      ...(combine === undefined ? [] : [numeric(combine, oldNumber!, operand!, written)]),
      writeElement(element, written),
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
    ...revalidate(b, element),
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
  ...revalidate(b, element),
  ...getIndex(b, element.typedArray, element.index, result),
]);

/** §25.4.11: the answer is ToIntegerOrInfinity of the value, not the element it became. */
const store = onElement("store", (b, element, [value], result) => {
  const integer = b.fresh();
  return [
    ...integerOrInfinity(b, element.instr, value!, integer),
    ...revalidate(b, element),
    writeElement(element, integer),
    b.intrinsic(element.instr, "js.number.box", [integer], result),
  ];
});

/** The string `text` as a carrier value. */
const answered =
  (b: ObjectStaticBuilders, text: string): Arm =>
  (r) => {
    const string = b.fresh();
    return [b.text(text, string), carried(string, r)];
  };

/** What tells `wait` from `waitAsync` in DoWait: how each answers at once, and how it waits for a positive time. */
interface WaitMode {
  readonly answer: (b: ObjectStaticBuilders, instr: IrInstr, text: string) => Arm;
  /** The wait at `element` for `timeout` milliseconds, which are more than 0 (Infinity: without end). */
  readonly suspend: (b: ObjectStaticBuilders, instr: IrInstr, element: WaitedElement, timeout: IrValueId) => Arm;
}

/**
 * The program's one agent blocks, so nothing can notify it: a finite timeout passes, and a wait without one never ends,
 * the run-time abort.
 */
const blocking: WaitMode = {
  answer: (b, _, text) => answered(b, text),
  suspend: (b, instr, _, timeout) => (r) => {
    const [infinity, finite] = [b.fresh(), b.fresh()];
    return [
      numberConst(Infinity, infinity),
      booleanOf("f64.lt", timeout, infinity, finite),
      b.branch(
        finite,
        (s) => [...(mayHoldWaiters(b.program) ? passTime(b, instr, timeout) : []), ...answered(b, "timed-out")(s)],
        (s) => b.abort(instr, "Atomics.wait without a timeout, which no other agent ends", s),
        r,
        CARRIER,
      ),
    ];
  },
};

/** (#8846) The agent goes on, and a promise stands for the wait: a program that calls it holds Promises. */
const promised: WaitMode = {
  answer: (b, instr, text) => (r) => {
    const value = b.fresh();
    return [...answered(b, text)(value), ...asyncResult(b, instr, false, value, r)];
  },
  suspend: (b, instr, element, timeout) => (r) => {
    const promise = b.fresh();
    return [...addWaiter(b, instr, element, timeout, promise), ...asyncResult(b, instr, true, promise, r)];
  },
};

/** The timeout `value` in milliseconds (DoWait steps 6-7) into `result`: at least 0; NaN, an absent one's, is no limit. */
function toTimeout(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const [number, isNumber] = [b.fresh(), b.fresh()];
  return [
    ...b.toNumber(instr, value, number),
    booleanOf("f64.eq", number, number, isNumber),
    b.branch(
      isNumber,
      (r) => nonNegative(b, number, r),
      (r) => [numberConst(Infinity, r)],
      result,
      F64,
    ),
  ];
}

/** DoWait (§25.4.3.14) of `Atomics.<name>` on an element of a shared buffer. */
const doWait =
  (name: "wait" | "waitAsync", { answer, suspend }: WaitMode): Algorithm =>
  (b, { instr, args }, result) => {
    const padded = paddedArguments(b, instr, args, ATOMICS_METHODS[name].length);
    const [typedArray, requested, value, limit] = padded.values as [IrValueId, IrValueId, IrValueId, IrValueId];
    const onIndex =
      (index: IrValueId): Arm =>
      (r) => {
        const [number, expected, timeout, old, oldNumber] = Array.from({ length: 5 }, b.fresh);
        const [equal, zero, waits] = Array.from({ length: 3 }, b.fresh);
        const awaited: Arm = (s) => [
          numberConst(0, zero!),
          booleanOf("f64.lt", zero!, timeout!, waits!),
          b.branch(
            waits!,
            suspend(b, instr, { typedArray, index }, timeout!),
            answer(b, instr, "timed-out"),
            s,
            CARRIER,
          ),
        ];
        return [
          ...b.toNumber(instr, value, number!),
          ...toInt32(b, number!, expected!),
          ...toTimeout(b, instr, limit, timeout!),
          ...readElement(b, { instr, typedArray, index }, old!, oldNumber!),
          booleanOf("f64.eq", oldNumber!, expected!, equal!),
          b.branch(equal!, awaited, answer(b, instr, "not-equal"), r, CARRIER),
        ];
      };
    const onShared: Arm = (r) => {
      const buffer = b.fresh();
      return [
        realmCall("js.object.typed-array-buffer", [typedArray], buffer),
        ...branded(
          b,
          buffer,
          REALM_BRAND.sharedArrayBuffer,
          atAtomicIndex(b, instr, typedArray, requested, onIndex),
          (s) => typeErrorAnswer(b, instr, `Atomics.${name} called on a TypedArray over no SharedArrayBuffer`, s),
        )(r),
      ];
    };
    return [
      ...padded.instrs,
      ...onIntegerTypedArray(b, instr, name, typedArray, WAITABLE_ELEMENTS, () => onShared)(result),
    ];
  };

/** §25.4.15: an absent count is no limit; one below 1 wakes nobody. */
const notify = onElement(
  "notify",
  (b, element, [count], result) => {
    const { instr } = element;
    const [limit, woken] = [b.fresh(), b.fresh()];
    const absent = b.holds(instr, count!, ["undefined"]);
    return [
      ...absent.instrs,
      b.branch(
        absent.cond,
        (r) => [numberConst(Infinity, r)],
        (r) => integerOrInfinity(b, instr, count!, r),
        limit,
        F64,
      ),
      ...(mayHoldWaiters(b.program) ? notifyWaiters(b, instr, element, limit, woken) : [numberConst(0, woken)]),
      b.intrinsic(instr, "js.number.box", [woken], result),
    ];
  },
  WAITABLE_ELEMENTS,
);

/** (#8846) Atomics.pause (ES2027) takes no parameter: a hint to the CPU, and nothing here waits for another agent. */
const pause: Algorithm = (b, { instr }, result) => [b.intrinsic(instr, "js.value.undefined", [], result)];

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
  pause,
  store,
  sub: readModifyWrite("sub", "f64.sub"),
  wait: doWait("wait", blocking),
  waitAsync: doWait("waitAsync", promised),
  xor: readModifyWrite("xor", "js.bitxor"),
};
