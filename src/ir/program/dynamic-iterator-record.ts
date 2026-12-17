// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8109) The iteration a front-end loop runs over a dynamic value on the Prepared path (a for-of statement, an array
 * binding pattern), whose steps are source code between the helper calls expanded here (`dynamic-for-of-helper.ts`):
 *
 * - `IR_DYN_ITERATOR_OPEN(iterable)` is GetIterator (`getIterator`, `dynamic-for-of.ts`). Its result names the
 *   iteration, whose Iterator Record lives in slots of the function, one set per iteration ({@link IterationSlots}).
 * - `IR_DYN_ITERATOR_STEP(iteration)` is IteratorStepValue: whether a value came (never again once [[Done]]), and
 *   `IR_DYN_ITERATOR_VALUE(iteration)` that value.
 * - `IR_DYN_ITERATOR_CLOSE(iteration)` and `IR_DYN_ITERATOR_CLOSE_THROW(iteration)` are IteratorClose of a normal and
 *   of a throw completion, where [[Done]] is false.
 *
 * A program's iterator runs by the protocol (`dynamic-iterator-protocol.ts`); a default array or TypedArray iterator
 * is not built: its walk reads the indices of the object it iterates, as `iteratorMethodOf` walks them. A step that
 * completes abruptly leaves [[Done]] set (§7.4.10), so the front end's close of that completion does nothing.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { readSlot, successor, writeSlot } from "./dynamic-index-loop.js";
import { elementAt, iteratedLength, type IndexedFamily } from "./dynamic-array-like.js";
import { getIterator, type Iterated, type IteratedFamily } from "./dynamic-for-of.js";
import {
  closeDefaultIterator,
  closeIterator,
  iteratorStep,
  type CloseCompletion,
} from "./dynamic-iterator-protocol.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed } from "./dynamic-realm-calls.js";
import { I32, i32Const } from "./dynamic-value-chains.js";
import { holdsFamily } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The slots of one iteration's record: the iterator's family, the iterator (or the object a walk reads), `next`, the
 * index of a walk, [[Done]], and the value of the last step. */
export interface IterationSlots {
  readonly family: number;
  readonly iterator: number;
  readonly next: number;
  readonly index: number;
  readonly done: number;
  readonly value: number;
}

/** The family slot's code of each family. */
const FAMILY_CODES: Readonly<Record<IteratedFamily, number>> = { iterator: 0, array: 1, typedArray: 2 };

const WHAT = "iteration";

/** The record slots of the iteration `iteration` names, allocated where it is first asked. */
function slotsOf(b: ObjectStaticBuilders, iteration: IrValueId): IterationSlots {
  const known = b.iterations.get(iteration);
  if (known !== undefined) return known;
  const slots = {
    family: b.slot(`${WHAT} iterator family`, { kind: "i32" }),
    iterator: b.slot(`${WHAT} iterator`, { kind: "externref" }),
    next: b.slot(`${WHAT} iterator next`, { kind: "externref" }),
    index: b.slot(`${WHAT} index`, { kind: "f64" }),
    done: b.slot(`${WHAT} iterator done`, { kind: "i32" }),
    value: b.slot(`${WHAT} iterator value`, { kind: "externref" }),
  };
  b.iterations.set(iteration, slots);
  return slots;
}

/** The constant `make` builds, written to `slot`. */
function writeConst(b: ObjectStaticBuilders, slot: number, make: (result: IrValueId) => IrInstr): IrInstr[] {
  const constant = b.fresh();
  return [make(constant), writeSlot(slot, constant)];
}

/** [[Done]] set to `done`. */
const writeDone = (b: ObjectStaticBuilders, slots: IterationSlots, done: boolean): IrInstr[] =>
  writeConst(b, slots.done, (r) => booleanConst(done, r));

/** `IR_DYN_ITERATOR_OPEN(iterable)`: GetIterator, its record written to the iteration's slots. */
export function dynamicIteratorOpen(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const iterable = instr.args[0]!;
  const slots = slotsOf(b, instr.result!);
  const opened: Iterated = (_, family, record) => (r) => {
    const read = record?.();
    return [
      ...writeConst(b, slots.family, (r) => i32Const(FAMILY_CODES[family], r)),
      ...(read
        ? [...read.instrs, writeSlot(slots.iterator, read.record.iterator), writeSlot(slots.next, read.record.next)]
        : [writeSlot(slots.iterator, iterable), ...writeConst(b, slots.index, (r) => numberConst(0, r))]),
      carried(iterable, r),
    ];
  };
  return [...writeDone(b, slots, false), ...getIterator(b, instr, iterable, WHAT, opened, instr.result!)];
}

/** The families an iteration of this program may hold: a program's iterator, and the default iterators it holds. */
const familiesOf = (b: ObjectStaticBuilders): readonly IteratedFamily[] =>
  (["iterator", "array", "typedArray"] as const).filter(
    (family) => family === "iterator" || holdsFamily(b.program, family),
  );

/** `arm` of the family the slot holds, each family's arm guarded by its code; the last one unguarded. */
function byFamily(
  b: ObjectStaticBuilders,
  slots: IterationSlots,
  arm: (family: IteratedFamily) => IrInstr[],
): IrInstr[] {
  const [last, ...rest] = [...familiesOf(b)].reverse();
  return rest.reduce<IrInstr[]>((otherwise, family) => {
    const [current, code, is] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      readSlot(slots.family, current, I32),
      i32Const(FAMILY_CODES[family], code),
      booleanOf("i32.eq", current, code, is),
      statementIf(is, arm(family), otherwise),
    ];
  }, arm(last!));
}

/** One step of a program iterator: IteratorStep, then Get(answer, "value") into the value slot where it proceeds. */
function protocolStep(b: ObjectStaticBuilders, instr: IrInstr, slots: IterationSlots): IrInstr[] {
  const [iterator, next, answer, proceed, value] = Array.from({ length: 5 }, b.fresh);
  const read = getNamed(b, answer, "value", value);
  return [
    readSlot(slots.iterator, iterator, CARRIER),
    readSlot(slots.next, next, CARRIER),
    ...iteratorStep(b, instr, WHAT, { iterator, next }, answer, proceed),
    statementIf(proceed, [...read.instrs, read.get, writeSlot(slots.value, value), ...writeDone(b, slots, false)]),
  ];
}

/** One step of a default iterator's walk: below the length, the value at the index, and the index advanced. */
function indexedStep(b: ObjectStaticBuilders, instr: IrInstr, slots: IterationSlots, family: IndexedFamily): IrInstr[] {
  const [object, index, end, below, value, following] = Array.from({ length: 6 }, b.fresh);
  return [
    readSlot(slots.iterator, object, CARRIER),
    readSlot(slots.index, index),
    ...iteratedLength(b, instr, family)(object, end),
    booleanOf("f64.lt", index, end, below),
    statementIf(below, [
      ...elementAt(b, object, index, value),
      writeSlot(slots.value, value),
      ...successor(b, index, following),
      writeSlot(slots.index, following),
      ...writeDone(b, slots, false),
    ]),
  ];
}

/**
 * `IR_DYN_ITERATOR_STEP(iteration)`: where [[Done]] is false, [[Done]] is set, then the family's step clears it where a
 * value comes; the answer is whether [[Done]] is false after it.
 */
export function dynamicIteratorStep(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const slots = slotsOf(b, instr.args[0]!);
  const [done, after] = [b.fresh(), b.fresh()];
  const step = byFamily(b, slots, (family) =>
    family === "iterator" ? protocolStep(b, instr, slots) : indexedStep(b, instr, slots, family),
  );
  return [
    readSlot(slots.done, done, BOOLEAN),
    statementIf(done, [], [...writeDone(b, slots, true), ...step]),
    readSlot(slots.done, after, BOOLEAN),
    { kind: "unary", op: "i32.eqz", rand: after, result: instr.result, resultType: BOOLEAN },
  ];
}

/** `IR_DYN_ITERATOR_VALUE(iteration)`: the value of the step that came last. */
export const dynamicIteratorValue = (b: ObjectStaticBuilders, instr: Call): IrInstr[] => [
  readSlot(slotsOf(b, instr.args[0]!).value, instr.result!, CARRIER),
];

/**
 * IteratorClose of `completion` where [[Done]] is false, which it sets: a program iterator's `return`, or a default
 * iterator's close (`closeDefaultIterator`).
 */
function close(b: ObjectStaticBuilders, instr: Call, completion: CloseCompletion): IrInstr[] {
  const slots = slotsOf(b, instr.args[0]!);
  const done = b.fresh();
  const closing = byFamily(b, slots, (family) => {
    if (family !== "iterator") return closeDefaultIterator(b, instr, WHAT) ?? [];
    const iterator = b.fresh();
    return [readSlot(slots.iterator, iterator, CARRIER), ...closeIterator(b, instr, WHAT, iterator, completion)];
  });
  return [readSlot(slots.done, done, BOOLEAN), statementIf(done, [], [...writeDone(b, slots, true), ...closing])];
}

/** `IR_DYN_ITERATOR_CLOSE(iteration)`: IteratorClose of a normal completion (`break`, `return`, a pattern's end). */
export const dynamicIteratorClose = (b: ObjectStaticBuilders, instr: Call): IrInstr[] => close(b, instr, "normal");

/** `IR_DYN_ITERATOR_CLOSE_THROW(iteration)`: IteratorClose of a throw completion, whose error the front end rethrows. */
export const dynamicIteratorCloseThrow = (b: ObjectStaticBuilders, instr: Call): IrInstr[] => close(b, instr, "throw");
