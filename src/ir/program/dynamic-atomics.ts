// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8540) §25.4 The Atomics functions, as algorithms of the realm's plain object (`REALM_OBJECT_ALGORITHMS`,
 * `dynamic-prototype-methods.ts`), over the contracts the TypedArrays have. A program of the Prepared path is one
 * agent: nothing runs between an element's Get and its Set, so the specification's steps are atomic as they stand.
 *
 * Every function on an element validates its TypedArray and its index first ({@link onIntegerTypedArray},
 * {@link atAtomicIndex}), then converts its operands to its content type (`dynamic-atomic-content.ts`). The ones that write, and `load`, then test the bounds once more,
 * as a conversion may have detached the buffer; `wait` takes only a shared buffer, which none detaches.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { ATOMICS_METHODS, type AtomicsMethod } from "../../shared/contracts/atomics-methods.js";
import type { Algorithm } from "./builtin-method-algorithms.js";
import { REALM_BRAND, type BigIntArrayConstructor, type TypedArrayConstructor } from "./builtin-prototype-keys.js";
import { arrayLength, requireInBounds } from "./dynamic-array-like.js";
import { anyOf, byContent, isElementType, type AtomicContent, type AtomicOperation } from "./dynamic-atomic-content.js";
import { toIndex } from "./dynamic-buffer.js";
import { getIndex } from "./dynamic-index-operations.js";
import { branded, requireBrand } from "./dynamic-builtin-methods.js";
import { truncatedNumber } from "./dynamic-number-steps.js";
import { paddedArguments, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeError, rangeErrorAnswer, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { heldElementConstructors } from "./dynamic-typed-array-content.js";
import { boxedBoolean, type Arm } from "./dynamic-value-chains.js";
import { CARRIER, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";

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

type ElementConstructor = TypedArrayConstructor | BigIntArrayConstructor;
const WAITABLE_ELEMENTS: readonly ElementConstructor[] = ["Int32Array", "BigInt64Array"];
const INTEGER_ELEMENTS: readonly ElementConstructor[] = [
  ...(["Int8Array", "Uint8Array", "Int16Array", "Uint16Array", "Uint32Array"] as const),
  ...WAITABLE_ELEMENTS,
  "BigUint64Array",
];

const ATOMIC_INDEX_MESSAGE = "Invalid atomic access index";

/**
 * ValidateIntegerTypedArray (§25.4.3.1) of `typedArray` for the function `name`, then `whole` of its element type:
 * one of `elements`, else the TypeError.
 */
function onIntegerTypedArray(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: AtomicsMethod,
  typedArray: IrValueId,
  elements: readonly ElementConstructor[],
  whole: (type: IrValueId) => Arm,
): Arm {
  const constructors = heldElementConstructors(b.program);
  const held = elements.filter((element) => constructors.includes(element));
  const message = `Atomics.${name} called on a value that is no ${held.join(", ")}`;
  const typed: Arm = (r) => {
    const [type, valid] = [b.fresh(), b.fresh()];
    return [
      ...requireInBounds(b, typedArray),
      realmCall("js.object.typed-array-element", [typedArray], type),
      ...isElementType(
        b,
        type,
        held.map((element) => constructors.indexOf(element)),
      )(valid),
      b.branch(valid, whole(type), (s) => typeErrorAnswer(b, instr, message, s), r, CARRIER),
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
    elements: readonly ElementConstructor[] = INTEGER_ELEMENTS,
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

/** {@link onElement} with the steps of the element's content type. */
const onContent = (
  name: AtomicsMethod,
  steps: (
    b: ObjectStaticBuilders,
    content: AtomicContent,
    element: TypedAtomicElement,
    operands: readonly IrValueId[],
    result: IrValueId,
  ) => IrInstr[],
): Algorithm =>
  onElement(name, (b, element, operands, result) =>
    byContent(b, element.type, (content) => (r) => steps(b, content, element, operands, r))(result),
  );

/** The element's value, of the content type `content`. */
const readElement = (
  b: ObjectStaticBuilders,
  { kind }: AtomicContent,
  { typedArray, index }: AtomicElement,
  value: IrValueId,
): IrInstr[] => {
  b.kinds.learn(value, [kind]);
  return getIndex(b, typedArray, index, value);
};

/**
 * AtomicReadModifyWrite (§25.4.3.17): the old value is the answer, and its combination with the operand is written, or
 * the operand alone where there is no `operation`.
 */
const readModifyWrite = (name: AtomicsMethod, operation?: AtomicOperation): Algorithm =>
  onContent(name, (b, content, element, [value], result) => {
    const { instr, typedArray, index } = element;
    const [operand, old] = [b.fresh(), b.fresh()];
    const written = operation === undefined ? operand : b.fresh();
    return [
      ...content.operand(instr, value!, operand),
      ...revalidate(b, element),
      ...readElement(b, content, element, old),
      ...(operation === undefined ? [] : content.combine(instr, operation, old, operand, written)),
      content.write(typedArray, index, written),
      carried(old, result),
    ];
  });

/** §25.4.6: the replacement is written where the element's bits are those of `expected` converted to its type. */
const compareExchange = onContent("compareExchange", (b, content, element, [expected, replacement], result) => {
  const { instr, typedArray, type, index } = element;
  const [expectedOperand, replacementOperand, old, same] = Array.from({ length: 4 }, b.fresh);
  return [
    ...content.operand(instr, expected!, expectedOperand!),
    ...content.operand(instr, replacement!, replacementOperand!),
    ...revalidate(b, element),
    ...readElement(b, content, element, old!),
    ...content.sameBits(instr, type, old!, expectedOperand!, same!),
    statementIf(same!, [content.write(typedArray, index, replacementOperand!)]),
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

/** §25.4.11: the answer is the converted value, not the element it became. */
const store = onContent("store", (b, content, element, [value], result) => {
  const { instr, typedArray, index } = element;
  const operand = b.fresh();
  return [
    ...content.operand(instr, value!, operand),
    ...revalidate(b, element),
    content.write(typedArray, index, operand),
    ...content.valueOf(instr, operand, result),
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
    (type: IrValueId, index: IrValueId) =>
    (content: AtomicContent): Arm =>
    (r) => {
      const [expected, limit, old, equal] = Array.from({ length: 4 }, b.fresh);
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
        ...content.operand(instr, value, expected!),
        ...b.toNumber(instr, timeout, limit!),
        ...readElement(b, content, { instr, typedArray, index }, old!),
        ...content.sameBits(instr, type, old!, expected!, equal!),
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
          atAtomicIndex(b, instr, typedArray, requested, (index) => byContent(b, type, suspend(type, index))),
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
  add: readModifyWrite("add", "add"),
  and: readModifyWrite("and", "and"),
  compareExchange,
  exchange: readModifyWrite("exchange"),
  isLockFree,
  load,
  notify,
  or: readModifyWrite("or", "or"),
  store,
  sub: readModifyWrite("sub", "subtract"),
  wait,
  xor: readModifyWrite("xor", "xor"),
};
