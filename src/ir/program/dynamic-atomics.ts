// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8540) §25.4 The Atomics functions, as algorithms of the realm's plain object (`REALM_OBJECT_ALGORITHMS`,
 * `dynamic-prototype-methods.ts`), over the contracts the TypedArrays have. A program of the Prepared path is one
 * agent: nothing runs between an element's Get and its Set, so the specification's steps are atomic as they stand.
 * (#10122) Where it shares its buffers' bytes with programs on other threads they are `dynamic-shared-memory.ts`'.
 *
 * Every function on an element validates its TypedArray and its index first ({@link onIntegerTypedArray},
 * {@link atAtomicIndex}), then converts its operands to its content type (`dynamic-atomic-content.ts`). The ones that
 * write, and `load`, then test the bounds once more, as a conversion may have detached the buffer; `wait` and (#8846)
 * `waitAsync` take only a shared buffer, which none detaches. Their waiters are `dynamic-agent-waiters.ts`'.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { ATOMICS_METHODS, type AtomicsMethod } from "../../shared/contracts/atomics-methods.js";
import type { Algorithm } from "./builtin-method-algorithms.js";
import { REALM_BRAND, type BigIntArrayConstructor, type TypedArrayConstructor } from "./builtin-prototype-keys.js";
import { arrayLength, requireInBounds, requireWriteAccess } from "./dynamic-array-like.js";
import { byContent, carriedText, type AtomicContent, type AtomicOperation } from "./dynamic-atomic-content.js";
import { toIndex } from "./dynamic-buffer.js";
import { getIndex } from "./dynamic-index-operations.js";
import { branded, requireBrand } from "./dynamic-builtin-methods.js";
import { asyncResult, letAgentsRun, notifyWaiters, passTime } from "./dynamic-agent-waiters.js";
import { integerOrInfinity, nonNegative, truncatedNumber } from "./dynamic-number-steps.js";
import { paddedArguments, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeError, rangeErrorAnswer, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import {
  blockThread,
  enlisted,
  notifyPrograms,
  promiseFor,
  replaceElement,
  untilUndisturbed,
} from "./dynamic-shared-memory.js";
import { heldElementConstructors, isElementType } from "./dynamic-typed-array-content.js";
import { anyOf, boxedBoolean, type Arm } from "./dynamic-value-chains.js";
import { addWaiter, mayHoldWaiters, placeOf, type WaitedElement } from "./dynamic-waiter-list.js";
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
 * one of `elements`, else the TypeError, (#9725) as where `name` writes and the buffer is immutable.
 */
function onIntegerTypedArray(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: AtomicsMethod,
  typedArray: IrValueId,
  elements: readonly ElementConstructor[],
  whole: (type: IrValueId) => Arm,
): Arm {
  const held = heldElementConstructors(b.program).filter((element) => elements.includes(element));
  const message = `Atomics.${name} called on a value that is no ${held.join(", ")}`;
  const typed: Arm = (r) => {
    const [type, valid] = [b.fresh(), b.fresh()];
    return [
      ...requireInBounds(b, typedArray),
      ...requireWriteAccess(b, typedArray, name),
      realmCall("js.object.typed-array-element", [typedArray], type),
      ...isElementType(b, type, held)(valid),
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

/**
 * The arguments of the function `name` on an element, after (#4365) the host's other agents ran ({@link letAgentsRun}):
 * an atomic operation is where they may.
 */
function elementArguments(b: ObjectStaticBuilders, instr: IrInstr, name: AtomicsMethod, args: readonly IrValueId[]) {
  const padded = paddedArguments(b, instr, args, ATOMICS_METHODS[name].length);
  return { instrs: [...letAgentsRun(b, instr), ...padded.instrs], values: padded.values };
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
    const padded = elementArguments(b, instr, name, args);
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
    const converted = [...content.operand(instr, value!, operand), ...revalidate(b, element)];
    const read = (r: IrValueId) => readElement(b, content, element, r);
    const combine = (r: IrValueId) =>
      operation === undefined ? [] : content.combine(instr, operation, r, operand, written);
    if (b.program.objects.sharesBytes) {
      const attempt = (seen: IrValueId, done: IrValueId) => [
        ...combine(seen),
        ...replaceElement(b, instr, content, element, [seen, written], done),
      ];
      return [...converted, ...untilUndisturbed(b, read, attempt, result)];
    }
    return [
      ...converted,
      ...read(old),
      ...combine(old),
      content.write(typedArray, index, written),
      carried(old, result),
    ];
  });

/** §25.4.6: the replacement is written where the element's bits are those of `expected` converted to its type. */
const compareExchange = onContent("compareExchange", (b, content, element, [expected, replacement], result) => {
  const { instr, typedArray, type, index } = element;
  const [expectedOperand, replacementOperand, old, same] = Array.from({ length: 4 }, b.fresh);
  const converted = [
    ...content.operand(instr, expected!, expectedOperand!),
    ...content.operand(instr, replacement!, replacementOperand!),
    ...revalidate(b, element),
  ];
  const read = (r: IrValueId) => readElement(b, content, element, r);
  if (b.program.objects.sharesBytes) {
    const attempt = (seen: IrValueId, done: IrValueId) => [
      ...content.sameBits(instr, type, seen, expectedOperand!, same!),
      b.branch(
        same!,
        (r) => replaceElement(b, instr, content, element, [seen, replacementOperand!], r),
        (r) => [booleanConst(true, r)],
        done,
        BOOLEAN,
      ),
    ];
    return [...converted, ...untilUndisturbed(b, read, attempt, result)];
  }
  return [
    ...converted,
    ...read(old!),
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

/** What tells `wait` from `waitAsync` in DoWait: how each answers at once, and how it waits for a positive time. */
interface WaitMode {
  readonly answer: (b: ObjectStaticBuilders, instr: IrInstr, text: string) => Arm;
  /** `wait` where AgentCanSuspend() (or no suspension is needed), else its TypeError. */
  readonly admit: (b: ObjectStaticBuilders, instr: IrInstr, wait: Arm) => Arm;
  /** The wait at `element` for `timeout` milliseconds, which are more than 0 (Infinity: without end). */
  readonly suspend: (b: ObjectStaticBuilders, instr: IrInstr, element: WaitedElement, timeout: IrValueId) => Arm;
  /** (#10122) The same of a waiter that is in the list of all programs already. */
  readonly suspendAmongPrograms: typeof blockThread;
}

/**
 * The program's one agent blocks, where it may (#9225), so nothing can notify it: a finite timeout passes, and a wait
 * without one never ends, the run-time abort.
 */
const blocking: WaitMode = {
  answer: (b, _, text) => carriedText(b, text),
  admit: (b, instr, wait) =>
    b.program.objects.cannotBlock
      ? (r) => typeErrorAnswer(b, instr, "Atomics.wait cannot be called by an agent that may not block", r)
      : wait,
  suspend: (b, instr, _, timeout) => (r) => {
    const [infinity, finite] = [b.fresh(), b.fresh()];
    return [
      numberConst(Infinity, infinity),
      booleanOf("f64.lt", timeout, infinity, finite),
      b.branch(
        finite,
        (s) => [...passTime(b, instr, timeout), ...carriedText(b, "timed-out")(s)],
        (s) => b.abort(instr, "Atomics.wait without a timeout, which no other agent ends", s),
        r,
        CARRIER,
      ),
    ];
  },
  suspendAmongPrograms: blockThread,
};

/** (#8846) The agent goes on, and a promise stands for the wait: a program that calls it holds Promises. */
const promised: WaitMode = {
  answer: (b, instr, text) => (r) => {
    const value = b.fresh();
    return [...carriedText(b, text)(value), ...asyncResult(b, instr, false, value, r)];
  },
  admit: (_b, _instr, wait) => wait,
  suspend: (b, instr, element, timeout) => (r) => {
    const promise = b.fresh();
    return [...addWaiter(b, instr, placeOf(b, element), timeout, promise), ...asyncResult(b, instr, true, promise, r)];
  },
  suspendAmongPrograms: (b, instr, waiter, timeout) => (r) => {
    const promise = b.fresh();
    return [...promiseFor(b, instr, waiter, timeout, promise), ...asyncResult(b, instr, true, promise, r)];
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
  (name: "wait" | "waitAsync", { answer, admit, suspend, suspendAmongPrograms }: WaitMode): Algorithm =>
  (b, { instr, args }, result) => {
    const padded = elementArguments(b, instr, name, args);
    const [typedArray, requested, value, limit] = padded.values as [IrValueId, IrValueId, IrValueId, IrValueId];
    const onIndex =
      (type: IrValueId, index: IrValueId) =>
      (content: AtomicContent): Arm =>
      (r) => {
        const [expected, timeout, old, equal, zero, waits] = Array.from({ length: 6 }, b.fresh);
        const element = { typedArray, index };
        const [timedOut, notEqual] = [answer(b, instr, "timed-out"), answer(b, instr, "not-equal")];
        const whereItWaits =
          (wait: Arm, otherwise: Arm): Arm =>
          (s) => [
            numberConst(0, zero!),
            booleanOf("f64.lt", zero!, timeout!, waits!),
            b.branch(waits!, wait, otherwise, s, CARRIER),
          ];
        const whereEqual =
          (whole: Arm): Arm =>
          (s) => [
            ...readElement(b, content, { instr, ...element }, old!),
            ...content.sameBits(instr, type, old!, expected!, equal!),
            b.branch(equal!, whole, notEqual, s, CARRIER),
          ];
        const suspended = (waiter: IrValueId) => suspendAmongPrograms(b, instr, waiter, timeout!);
        const compared = b.program.objects.sharesBytes
          ? whereItWaits(enlisted(b, instr, content, element, expected!, suspended, notEqual), whereEqual(timedOut))
          : whereEqual(whereItWaits(suspend(b, instr, element, timeout!), timedOut));
        return [
          ...content.operand(instr, value, expected!),
          ...toTimeout(b, instr, limit, timeout!),
          ...admit(b, instr, compared)(r),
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
            atAtomicIndex(b, instr, typedArray, requested, (index) => byContent(b, type, onIndex(type, index))),
            (s) => typeErrorAnswer(b, instr, `Atomics.${name} called on a TypedArray over no SharedArrayBuffer`, s),
          )(r),
        ];
      };
    return [...padded.instrs, ...onIntegerTypedArray(b, instr, name, typedArray, WAITABLE_ELEMENTS, onShared)(result)];
  };

/** The waiters at `element` that `notify` wakes, at most `limit`; their number into `woken`. */
function wakeWaiters(b: ObjectStaticBuilders, element: AtomicElement, limit: IrValueId, woken: IrValueId): IrInstr[] {
  if (b.program.objects.sharesBytes) return notifyPrograms(b, element.instr, element, limit, woken);
  return mayHoldWaiters(b.program) ? notifyWaiters(b, element.instr, element, limit, woken) : [numberConst(0, woken)];
}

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
      ...wakeWaiters(b, element, limit, woken),
      b.intrinsic(instr, "js.number.box", [woken], result),
    ];
  },
  WAITABLE_ELEMENTS,
);

/** (#8846) Atomics.pause (ES2027) takes no parameter: a hint to the CPU, and nothing here waits for another agent. */
const pause: Algorithm = (b, { instr }, result) => [b.intrinsic(instr, "js.value.undefined", [], result)];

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
  pause,
  store,
  sub: readModifyWrite("sub", "subtract"),
  wait: doWait("wait", blocking),
  waitAsync: doWait("waitAsync", promised),
  xor: readModifyWrite("xor", "xor"),
};
