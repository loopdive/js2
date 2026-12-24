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
 * - (#8139) `IR_DYN_ITERATOR_DELEGATE(iteration, mode, received)` is the step of a `yield*`: the iterator's `next`,
 *   `throw` or `return`, by the resume mode (`RESUME_MODE`), called with what the generator received; its answer is
 *   the inner result object.
 *
 * A program's iterator runs by the protocol (`dynamic-iterator-protocol.ts`); a default array or TypedArray iterator
 * is not built: its walk reads the indices of the object it iterates, as `iteratorMethodOf` walks them. A step that
 * completes abruptly leaves [[Done]] set (§7.4.10), so the front end's close of that completion does nothing.
 *
 * A built-in that consumes an iterable holds its whole loop ({@link forEachIterated}), over the same record.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { readSlot, successor, writeSlot } from "./dynamic-index-loop.js";
import { getIndex } from "./dynamic-index-operations.js";
import { iteratedLength, type IndexedFamily } from "./dynamic-array-like.js";
import { getIterator, indexedValues, type Iterated, type IteratedFamily } from "./dynamic-for-of.js";
import { RESUME_MODE } from "../../shared/contracts/frame-auxiliaries.js";
import {
  closeDefaultIterator,
  closeIterator,
  delegateDefaultStep,
  delegateStep,
  forEachIteratorValue,
  iteratorStepValue,
  type CloseCompletion,
  type ProtocolMethod,
  type ValueStep,
} from "./dynamic-iterator-protocol.js";
import { iterResult } from "./dynamic-generators.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { I32, byCode, i32Const, type CodeTest } from "./dynamic-value-chains.js";
import { holdsFamily, objectKinds } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The slots GetIterator's record is written to: the iterator's family, the iterator (or the object a walk reads) and
 * `next`. */
interface RecordSlots {
  readonly family: number;
  readonly iterator: number;
  readonly next: number;
}

/** The slots of one iteration: its record, the index of a walk, [[Done]], and the value of the last step. */
export interface IterationSlots extends RecordSlots {
  readonly index: number;
  readonly done: number;
  readonly value: number;
}

/**
 * The family slot's code of each family, (#8401) of an async iterator and (#8415) of a value without an iterator, which
 * is no iteration (`dynamic-async-iterator-record.ts`).
 */
export const FAMILY_CODES = {
  iterator: 0,
  array: 1,
  typedArray: 2,
  async: 3,
  arrayLike: 4,
} as const satisfies Readonly<Record<IteratedFamily | "async" | "arrayLike", number>>;

export const WHAT = "iteration";

const recordSlots = (b: ObjectStaticBuilders, what: string): RecordSlots => ({
  family: b.slot(`${what} iterator family`, { kind: "i32" }),
  iterator: b.slot(`${what} iterator`, { kind: "externref" }),
  next: b.slot(`${what} iterator next`, { kind: "externref" }),
});

/** The program iterator's record the slots hold. */
export function readRecord(b: ObjectStaticBuilders, slots: RecordSlots) {
  const record = { iterator: b.fresh(), next: b.fresh() };
  return {
    record,
    instrs: [readSlot(slots.iterator, record.iterator, CARRIER), readSlot(slots.next, record.next, CARRIER)],
  };
}

/** The record slots of the iteration `iteration` names, allocated where it is first asked. */
export function slotsOf(b: ObjectStaticBuilders, iteration: IrValueId): IterationSlots {
  const known = b.iterations.get(iteration);
  if (known !== undefined) return known;
  const slots = {
    ...recordSlots(b, WHAT),
    index: b.slot(`${WHAT} index`, { kind: "f64" }),
    done: b.slot(`${WHAT} iterator done`, { kind: "i32" }),
    value: b.slot(`${WHAT} iterator value`, { kind: "externref" }),
  };
  b.iterations.set(iteration, slots);
  return slots;
}

/** The constant `make` builds, written to `slot`. */
export function writeConst(b: ObjectStaticBuilders, slot: number, make: (result: IrValueId) => IrInstr): IrInstr[] {
  const constant = b.fresh();
  return [make(constant), writeSlot(slot, constant)];
}

/** [[Done]] set to `done`. */
export const writeDone = (b: ObjectStaticBuilders, slots: IterationSlots, done: boolean): IrInstr[] =>
  writeConst(b, slots.done, (r) => booleanConst(done, r));

/**
 * `IR_DYN_ITERATOR_OPEN(iterable)`: GetIterator, its record written to the iteration's slots. (#8139) The index is
 * written for every family, so that a family whose walk GetIterator does not take still holds it where its step reads
 * it (a generator's state graph).
 */
export const dynamicIteratorOpen = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  openIteration(b, instr, (iterable, opened) => getIterator(b, instr, iterable, WHAT, opened, instr.result!));

/** The iteration `open` begins with `opened`, which writes the record of a sync iterator to the iteration's slots. */
export function openIteration(
  b: ObjectStaticBuilders,
  instr: Call,
  open: (iterable: IrValueId, opened: Iterated) => IrInstr[],
): IrInstr[] {
  const iterable = instr.args[0]!;
  const slots = slotsOf(b, instr.result!);
  return [
    ...writeDone(b, slots, false),
    ...writeConst(b, slots.index, (r) => numberConst(0, r)),
    ...open(iterable, writeRecord(b, slots, iterable)),
  ];
}

/** The arm of GetIterator that writes its record of `iterable` to `slots`. */
const writeRecord =
  (b: ObjectStaticBuilders, slots: RecordSlots, iterable: IrValueId): Iterated =>
  (_, family, record) =>
  (r) => {
    const read = record?.();
    return [
      ...writeConst(b, slots.family, (r) => i32Const(FAMILY_CODES[family], r)),
      ...(read
        ? [...read.instrs, writeSlot(slots.iterator, read.record.iterator), writeSlot(slots.next, read.record.next)]
        : [writeSlot(slots.iterator, iterable)]),
      carried(iterable, r),
    ];
  };

/** The families an iteration of this program may hold: a program's iterator, and the default iterators it holds. */
const familiesOf = (b: ObjectStaticBuilders): readonly IteratedFamily[] =>
  (["iterator", "array", "typedArray"] as const).filter(
    (family) => family === "iterator" || holdsFamily(b.program, family),
  );

/** `arm` of the family the slot holds, one of `families`. */
export function byFamily(
  b: ObjectStaticBuilders,
  slots: RecordSlots,
  arm: (family: IteratedFamily) => IrInstr[],
  families = familiesOf(b),
): IrInstr[] {
  const test: CodeTest = (value) => {
    const [current, code, is] = [b.fresh(), b.fresh(), b.fresh()];
    return {
      instrs: [readSlot(slots.family, current, I32), i32Const(value, code), booleanOf("i32.eq", current, code, is)],
      is,
    };
  };
  return byCode(
    families.map((family) => [family, FAMILY_CODES[family]] as const),
    test,
    arm,
  );
}

/**
 * (#8097) `step` of each value `iterable` yields (GetIterator, then IteratorStepValue until done), for `what`: a
 * default iterator's walk over indices or a program iterator's protocol, whose `step` closes it where it throws.
 * GetIterator writes its record first, so the loops and `step` stand once per family, not once per way to an iterator.
 */
export function forEachIterated(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  iterable: IrValueId,
  what: string,
  step: ValueStep,
): IrInstr[] {
  const slots = recordSlots(b, what);
  const families = new Set<IteratedFamily>();
  const write = writeRecord(b, slots, iterable);
  // The families this iterable may have, which can be fewer than the program's: a loop nothing reaches would write
  // `step` once more. Counted where the arm is written, because GetIterator also makes arms it then leaves out.
  const iterated: Iterated = (values, family, record) => (r) => {
    families.add(family);
    return write(values, family, record)(r);
  };
  const open = getIterator(b, instr, iterable, what, iterated, b.fresh());
  const loop = (family: IteratedFamily): IrInstr[] => {
    if (family === "iterator") {
      const { record, instrs } = readRecord(b, slots);
      b.kinds.learn(record.iterator, objectKinds(b.admitted));
      return [...instrs, ...forEachIteratorValue(b, instr, what, record, step)];
    }
    const walked = b.fresh();
    b.kinds.learn(walked, objectKinds(b.admitted));
    return [readSlot(slots.iterator, walked, CARRIER), ...indexedValues(b, instr, what, walked, family)(step)];
  };
  // A value of a kind that never iterates leaves no family: GetIterator throws.
  return families.size === 0 ? open : [...open, ...byFamily(b, slots, loop, [...families])];
}

/** One step of a program iterator: IteratorStep, then Get(answer, "value") into the value slot where it proceeds. */
function protocolStep(b: ObjectStaticBuilders, instr: IrInstr, slots: IterationSlots): IrInstr[] {
  const { record, instrs } = readRecord(b, slots);
  return [
    ...instrs,
    ...iteratorStepValue(b, instr, WHAT, record, (value) => [
      writeSlot(slots.value, value),
      ...writeDone(b, slots, false),
    ]),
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
      ...getIndex(b, object, index, value),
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

/** `arm` of the resume mode `mode` holds (`RESUME_MODE`). */
export function byMode(b: ObjectStaticBuilders, mode: IrValueId, arm: (name: ProtocolMethod) => IrInstr[]): IrInstr[] {
  const test: CodeTest = (value) => {
    const [code, is] = [b.fresh(), b.fresh()];
    return { instrs: [i32Const(value, code), booleanOf("i32.eq", mode, code, is)], is };
  };
  const known = b.definitions.get(mode);
  const modes = (Object.entries(RESUME_MODE) as [ProtocolMethod, number][]).filter(
    ([, code]) => known?.kind !== "const" || known.value.kind !== "i32" || known.value.value === code,
  );
  return byCode(modes, test, arm);
}

/** A `yield*`'s `next` over a default iterator's walk: the result of its step's value, or the done result. */
function indexedDelegateNext(b: ObjectStaticBuilders, instr: IrInstr, slots: IterationSlots, family: IndexedFamily) {
  const [done, value, answer] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    ...writeDone(b, slots, true),
    ...indexedStep(b, instr, slots, family),
    readSlot(slots.done, done, BOOLEAN),
    b.branch(
      done,
      (r) => [b.intrinsic(instr, "js.value.undefined", [], r)],
      (r) => [readSlot(slots.value, r, CARRIER)],
      value,
      CARRIER,
    ),
    ...iterResult(b, instr, value, done, answer),
    writeSlot(slots.value, answer),
  ];
}

/**
 * `IR_DYN_ITERATOR_DELEGATE(iteration, mode, received)`: the step of a `yield*` resumed in `mode`, whose answer the value
 * slot holds: a program iterator's method by the protocol (`delegateStep`), or a default iterator's walk, which has no
 * `throw` or `return` (`delegateDefaultStep`).
 */
export function dynamicIteratorDelegate(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [iteration, mode, received] = instr.args as [IrValueId, IrValueId, IrValueId];
  const slots = slotsOf(b, iteration);
  return [
    ...byFamily(b, slots, (family) => byMode(b, mode, (name) => syncStep(b, instr, slots, family, name, received))),
    readSlot(slots.value, instr.result!, CARRIER),
  ];
}

/**
 * The step of a sync iterator of `family` by its method `name`, called with `received` where there is one; its result
 * object goes to the value slot. `lacking` runs where the iterator has no such method.
 */
export function syncStep(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  slots: IterationSlots,
  family: IteratedFamily,
  name: ProtocolMethod,
  received: IrValueId | undefined,
  lacking: IrInstr[] = [],
): IrInstr[] {
  if (family !== "iterator") {
    if (name === "next") return indexedDelegateNext(b, instr, slots, family);
    const answer = b.fresh();
    return [...lacking, ...delegateDefaultStep(b, instr, WHAT, name, received, answer), writeSlot(slots.value, answer)];
  }
  const { record, instrs } = readRecord(b, slots);
  const answer = b.fresh();
  return [
    ...instrs,
    ...delegateStep(b, instr, WHAT, name, record, received, answer, lacking),
    writeSlot(slots.value, answer),
  ];
}
