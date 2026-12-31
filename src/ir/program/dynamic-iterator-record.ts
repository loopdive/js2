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
 * is not built: its walk reads the indices of the object it iterates, as `indexedValues` (`dynamic-iterated-values.ts`) walks them. A step that
 * completes abruptly leaves [[Done]] set (§7.4.10), so the front end's close of that completion does nothing.
 *
 * A built-in that consumes an iterable holds its whole loop (`overIterable`, `dynamic-iterated-values.ts`), over the same record.
 */
import { arrayOfValues } from "./dynamic-array-constructors.js";
import { IR_DYN_ITERATOR_OPEN_SINGLE } from "../../shared/contracts/dynamic-for-of-helper.js";
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { readSlot, successor, writeSlot } from "./dynamic-index-loop.js";
import { getIndex } from "./dynamic-index-operations.js";
import { iteratedLength, type IndexedFamily } from "./dynamic-array-like.js";
import { getIterator, type Iterated, type IteratedFamily } from "./dynamic-for-of.js";
import { RESUME_MODE } from "../../shared/contracts/frame-auxiliaries.js";
import {
  closeDefaultIterator,
  closeIterator,
  delegateDefaultStep,
  delegateStep,
  iteratorStepValue,
  sharesProtocol,
  type CloseCompletion,
  type ProtocolMethod,
  type RecordRead,
} from "./dynamic-iterator-protocol.js";
import { iterResult } from "./dynamic-generators.js";
import { isRuntimeCall, realmCall } from "./dynamic-realm-calls.js";
import { recordIn } from "./dynamic-iterator-pair.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { SHARED_ITERATION, WHAT } from "./dynamic-shared-iteration.js";
import { I32, byCode, i32Const, type Arm, type CodeTest } from "./dynamic-value-chains.js";
import { crossesRealms, holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { sharedCall } from "./shared-function-family.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The slots GetIterator's record is written to: the iterator's family, the iterator (or the object a walk reads) and
 * `next`. */
export interface RecordSlots {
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
 * The family slot's code of each family, (#8401) of an async iterator, (#8415) of a value without an iterator, which
 * is no iteration (`dynamic-async-iterator-record.ts`), and (#10084) of one value in place of the array that holds it.
 */
export const FAMILY_CODES = {
  iterator: 0,
  array: 1,
  typedArray: 2,
  async: 3,
  arrayLike: 4,
  single: 5,
} as const satisfies Readonly<Record<StepFamily | "async" | "arrayLike", number>>;

export const recordSlots = (b: ObjectStaticBuilders, what: string): RecordSlots => ({
  family: b.slot(`${what} iterator family`, { kind: "i32" }),
  iterator: b.slot(`${what} iterator`, { kind: "externref" }),
  next: b.slot(`${what} iterator next`, { kind: "externref" }),
});

/** The program iterator's record the slots hold. */
export function readRecord(b: ObjectStaticBuilders, slots: RecordSlots): RecordRead {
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
  openIteration(b, instr, (iterable, opened) => openRecord(b, instr, iterable, WHAT, opened, instr.result!));

/**
 * (#10084) `IR_DYN_ITERATOR_OPEN_SINGLE(value, single)`: GetIterator of `[value]` where `single` holds, else of `value`. The
 * array is made only where the program changed how arrays are iterated.
 */
export function dynamicIteratorOpenSingle(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [value, single] = instr.args as readonly [IrValueId, IrValueId];
  const [steps, iterable] = [b.fresh(), b.fresh()];
  const slots = slotsOf(b, instr.result!);
  return openIteration(b, instr, (_, opened) => [
    b.branch(
      single,
      (known) => [realmCall("js.object.keeps-array-iterator", [], known)],
      (no) => [booleanConst(false, no)],
      steps,
      BOOLEAN,
    ),
    b.branch(
      steps,
      opened("single"),
      (r) => [
        b.branch(
          single,
          (made) => arrayOfValues(b, [value], made),
          (same) => [carried(value, same)],
          iterable,
          CARRIER,
        ),
        ...openRecord(b, instr, iterable, WHAT, writeRecord(b, slots, iterable), r),
      ],
      instr.result!,
      CARRIER,
    ),
  ]);
}

/** The iteration `open` begins with `opened`, which leaves the record of a sync iterator in the iteration's slots. */
export function openIteration(
  b: ObjectStaticBuilders,
  instr: Call,
  open: (iterable: IrValueId, opened: ReturnType<typeof writeRecord>) => IrInstr[],
): IrInstr[] {
  const iterable = instr.args[0]!;
  const slots = slotsOf(b, instr.result!);
  return [
    ...writeDone(b, slots, false),
    ...writeConst(b, slots.index, (r) => numberConst(0, r)),
    ...open(iterable, writeRecord(b, slots, iterable)),
  ];
}

/** What the front end's steps iterate: the values of an iterator, or (#10084) one value. */
type StepFamily = IteratedFamily | "single";

/** The arm of GetIterator that writes its record of `iterable` to `slots`, also of an async iterator. */
export const writeRecord =
  (b: ObjectStaticBuilders, slots: RecordSlots, iterable: IrValueId) =>
  (family: StepFamily | "async", record?: () => RecordRead): Arm =>
  (r) => {
    const read = record?.();
    return [
      ...writeConst(b, slots.family, (code) => i32Const(FAMILY_CODES[family], code)),
      ...(read
        ? [...read.instrs, writeSlot(slots.iterator, read.record.iterator), writeSlot(slots.next, read.record.next)]
        : [writeSlot(slots.iterator, iterable)]),
      carried(iterable, r),
    ];
  };

/** GetIterator of `iterable` for `what`, as `opened` takes it, into `result`: by the shared function where one pays. */
export function openRecord(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  iterable: IrValueId,
  what: string,
  opened: Iterated,
  result: IrValueId,
): IrInstr[] {
  // Written out, the loop over a short array literal is an eighth faster, for 3.5 KB more at the site.
  const specified: Arm =
    !sharesProtocol(b) || b.kinds.kindsOf(iterable).length === 1
      ? (r) => getIterator(b, instr, iterable, what, opened, r)
      : (r) => {
          const answer = b.fresh();
          return [
            sharedCall(instr, SHARED_ITERATION.helperOf("open"), [iterable], answer, CARRIER),
            ...openedAs(b, instr, answer, opened)(r),
          ];
        };
  return unlessByIndices(b, iterable, opened("array"), specified)(result);
}

/**
 * (#10062) Whether the realm of `program` can tell at once that arrays are iterated by its own functions. (#8781) The
 * copies of a function for further realms would share what the test keeps.
 */
export const walksArraysAtOnce = (program: LegalizationProgram): boolean =>
  holdsFamily(program, "array") && !crossesRealms(program) && !forcesMiss();

/** (#10062) `byIndices` where the realm knows at once that iterating `iterable` walks an array, else `specified`. */
function unlessByIndices(b: ObjectStaticBuilders, iterable: IrValueId, byIndices: Arm, specified: Arm): Arm {
  if (!walksArraysAtOnce(b.program) || !b.kinds.kindsOf(iterable).includes("object")) return specified;
  // (#9598) Where the program leaves the iteration of arrays alone, their brand tells the same for less.
  if (b.program.arrayIterationIsRealms) return specified;
  const known = b.fresh();
  return (r) => [
    realmCall("js.object.iterates-by-indices", [iterable], known),
    b.branch(known, byIndices, specified, r, CARRIER),
  ];
}

/** `opened` of what the shared GetIterator answered: the Number of a walked family, or the pair of a record. */
function openedAs(b: ObjectStaticBuilders, instr: IrInstr, answer: IrValueId, opened: Iterated): Arm {
  const byRecord = opened("iterator", () => recordIn(b, answer));
  const [last, ...others] = familiesOf(b).filter((family) => family !== "iterator");
  if (last === undefined) return byRecord;
  const walked = others.reduce<Arm>((otherwise, family) => {
    const [code, expected, is] = [b.fresh(), b.fresh(), b.fresh()];
    return (r) => [
      b.intrinsic(instr, "js.number.unbox", [answer], code),
      numberConst(FAMILY_CODES[family], expected),
      booleanOf("f64.eq", code, expected, is),
      b.branch(is, opened(family), otherwise, r, CARRIER),
    ];
  }, opened(last));
  const walks = b.holds(instr, answer, ["number"]);
  return (r) => [...walks.instrs, b.branch(walks.cond, walked, byRecord, r, CARRIER)];
}

/** The families an iteration of this program may hold: a program's iterator, and the default iterators it holds. */
const familiesOf = (b: ObjectStaticBuilders): readonly IteratedFamily[] =>
  (["iterator", "array", "typedArray"] as const).filter(
    (family) => family === "iterator" || holdsFamily(b.program, family),
  );

/** Whether the family slot holds a code. */
export const familyTest =
  (b: ObjectStaticBuilders, { family }: RecordSlots): CodeTest =>
  (value) => {
    const [current, code, is] = [b.fresh(), b.fresh(), b.fresh()];
    return {
      instrs: [readSlot(family, current, I32), i32Const(value, code), booleanOf("i32.eq", current, code, is)],
      is,
    };
  };

/** `arm` of the family the slot holds, one of `families`. */
export const byFamilyOf = <F extends keyof typeof FAMILY_CODES>(
  b: ObjectStaticBuilders,
  slots: RecordSlots,
  families: readonly F[],
  arm: (family: F) => IrInstr[],
): IrInstr[] =>
  byCode(
    families.map((family) => [family, FAMILY_CODES[family]] as const),
    familyTest(b, slots),
    arm,
  );

/** {@link byFamilyOf} for any iterator of the program. */
export const byFamily = (
  b: ObjectStaticBuilders,
  slots: RecordSlots,
  arm: (family: IteratedFamily) => IrInstr[],
): IrInstr[] => byFamilyOf(b, slots, familiesOf(b), arm);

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

/**
 * One step of a default iterator's walk: below the length, the value at the index and [[Done]] cleared. The index is
 * advanced at the end too, where no step follows. (#9598) An element of a dense array is there below the length, and
 * reading it runs no code.
 */
function indexedStep(b: ObjectStaticBuilders, instr: IrInstr, slots: IterationSlots, family: IndexedFamily): IrInstr[] {
  const [object, index, end, below, value, element, missed, following] = Array.from({ length: 8 }, b.fresh);
  const came = (yielded: IrValueId) => [writeSlot(slots.value, yielded), ...writeDone(b, slots, false)];
  const specified = [
    ...iteratedLength(b, instr, family)(object, end),
    booleanOf("f64.lt", index, end, below),
    statementIf(below, [...getIndex(b, object, index, value), ...came(value)]),
  ];
  return [
    readSlot(slots.iterator, object, CARRIER),
    readSlot(slots.index, index),
    ...(family === "array" && !forcesMiss()
      ? [
          realmCall("js.object.dense-element", [object, index], element),
          { kind: "unary", op: "ref.is_null", rand: element, result: missed, resultType: BOOLEAN } as const,
          statementIf(missed, specified, came(element)),
        ]
      : specified),
    ...successor(b, index, following),
    writeSlot(slots.index, following),
  ];
}

/** One step of an iteration over one value: the value slot has it, and the index says that it came. */
function singleStep(b: ObjectStaticBuilders, slots: IterationSlots): IrInstr[] {
  const [index, none, first, value] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  return [
    readSlot(slots.index, index),
    numberConst(0, none),
    booleanOf("f64.eq", index, none, first),
    statementIf(first, [
      readSlot(slots.iterator, value, CARRIER),
      writeSlot(slots.value, value),
      ...writeConst(b, slots.index, (r) => numberConst(1, r)),
      ...writeDone(b, slots, false),
    ]),
  ];
}

/** The families of the iteration that `instr`, a step or a close, names. Where it may be one value, most others are lists. */
function familiesAt(b: ObjectStaticBuilders, { args }: Call): readonly StepFamily[] {
  const families = familiesOf(b);
  return isRuntimeCall(b.definitions.get(args[0]!), IR_DYN_ITERATOR_OPEN_SINGLE)
    ? ["array", "single", ...families.filter((family) => family !== "array")]
    : families;
}

/**
 * `IR_DYN_ITERATOR_STEP(iteration)`: where [[Done]] is false, [[Done]] is set, then the family's step clears it where a
 * value comes; the answer is whether [[Done]] is false after it.
 */
export function dynamicIteratorStep(b: ObjectStaticBuilders, instr: Call, multiple = false): IrInstr[] {
  const slots = slotsOf(b, instr.args[0]!);
  const [done, after] = [b.fresh(), b.fresh()];
  const stepOf = (family: StepFamily): IrInstr[] => {
    if (family === "single") return singleStep(b, slots);
    return family === "iterator" ? protocolStep(b, instr, slots) : indexedStep(b, instr, slots, family);
  };
  const families = multiple ? familiesOf(b) : familiesAt(b, instr);
  const step = byFamilyOf(b, slots, families, stepOf);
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
  const closeOf = (family: StepFamily): IrInstr[] => {
    if (family !== "iterator") return closeDefaultIterator(b, instr, WHAT) ?? [];
    const iterator = b.fresh();
    return [readSlot(slots.iterator, iterator, CARRIER), ...closeIterator(b, instr, WHAT, iterator, completion)];
  };
  const closing = byFamilyOf(b, slots, familiesAt(b, instr), closeOf);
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
