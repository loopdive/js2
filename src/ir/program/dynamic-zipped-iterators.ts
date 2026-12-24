// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9054) The open iterators of `Iterator.zip` and `Iterator.zipKeyed` in the dynamic-value legalization, and
 * IteratorZip's steps (joint iteration proposal) over them. They are a realm array no program reaches of records
 * « iterator, next », `null` where an iterator is done, closed or running: what closes them all passes over it.
 *
 * The source of the helper object (`dynamic-iterator-helper-object.ts`) is the argument vector « open iterators, mode,
 * padding », for `zipKeyed` with the keys too, and its count is that of the iterators, in the mode
 * "longest" of those not done.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { appendAt, createDataProperty, emptyArray, listLength } from "./dynamic-array-like.js";
import { DOWN, INDEX, descending, indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { createIndex, getIndex } from "./dynamic-index-operations.js";
import { recordIn, type HelperStep } from "./dynamic-iterator-helper-object.js";
import {
  closeIterator,
  closingOnThrow,
  iteratorStep,
  iteratorStepValue,
  type CloseCompletion,
} from "./dynamic-iterator-protocol.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentOf, isText, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import {
  BOOLEAN,
  booleanConst,
  booleanOf,
  difference,
  nullConst,
  numberConst,
  statementIf,
} from "./dynamic-value-types.js";

/** Takes the iterator at `index` out of `open`. */
function takeOut(b: ObjectStaticBuilders, open: IrValueId, index: IrValueId): IrInstr[] {
  const none = b.fresh();
  return [nullConst(none), createIndex(open, index, none)];
}

/** IteratorClose, with `completion`, of each iterator in `open`, the last one first. */
function closeEach(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  open: IrValueId,
  completion: CloseCompletion,
): IrInstr[] {
  const length = b.fresh();
  const { instrs: bounds, first, end } = descending(b, length);
  const close = (index: IrValueId): IrInstr[] => {
    const [pair, closed] = [b.fresh(), b.fresh()];
    const { instrs, record } = recordIn(b, pair);
    return [
      ...getIndex(b, open, index, pair),
      ...b.anyKind(instr, ["null"], pair, closed),
      statementIf(
        closed,
        [],
        [...takeOut(b, open, index), ...instrs, ...closeIterator(b, instr, what, record.iterator, completion)],
      ),
    ];
  };
  const name = `${what} closing, ${completion}`;
  return [...listLength(b, instr, open, length), ...bounds, ...indexLoop(b, name, first, end, close, DOWN)];
}

/** `steps`; what they throw closes the iterators in `open` (IfAbruptCloseIterators). */
export const closingEachOnThrow = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  open: IrValueId,
  steps: IrInstr[],
): IrInstr => closingOnThrow(b, what, closeEach(b, instr, what, open, "throw"), steps);

/** IteratorCloseAll of `open` with a normal completion: the first error of a close is thrown once the rest is closed. */
export const closeAll = (b: ObjectStaticBuilders, instr: IrInstr, what: string, open: IrValueId): IrInstr =>
  closingEachOnThrow(b, instr, what, open, closeEach(b, instr, what, open, "normal"));

/** What the steps of one `next` share: the parts of the source, and the slot that says the iteration is over. */
interface Zipping {
  readonly step: HelperStep;
  readonly open: IrValueId;
  readonly mode: IrValueId;
  readonly length: IrValueId;
  readonly over: number;
}

/** The TypeError of iterators of different lengths in the mode "strict". */
const unequal = ({ b, instr, what }: HelperStep): IrInstr[] =>
  typeErrorAnswer(b, instr, `${what}: the iterators have different lengths`, b.fresh());

/** Mode "strict", where the iterator at `index` is done: it must be the first, and the others done with it. */
function requireEachDone({ step, open, length }: Zipping, index: IrValueId): IrInstr[] {
  const { b, instr, what } = step;
  const [zero, later, one] = [b.fresh(), b.fresh(), b.fresh()];
  const visit = (other: IrValueId): IrInstr[] => {
    const [pair, answer, proceeds] = [b.fresh(), b.fresh(), b.fresh()];
    const { instrs, record } = recordIn(b, pair);
    return [
      ...getIndex(b, open, other, pair),
      ...takeOut(b, open, other),
      ...instrs,
      ...iteratorStep(b, instr, what, record, answer, proceeds),
      statementIf(proceeds, [createIndex(open, other, pair), ...unequal(step)]),
    ];
  };
  return [
    numberConst(0, zero),
    booleanOf("f64.lt", zero, index, later),
    statementIf(later, unequal(step)),
    numberConst(1, one),
    ...indexLoop(b, `${what} strict`, one, length, visit),
  ];
}

/** What the end of the iterator at `index` does by the mode: `pads` its value, or the iteration is over. */
function whereDone(zipping: Zipping, index: IrValueId, pads: () => IrInstr[]): IrInstr[] {
  const { step, mode, over } = zipping;
  const { b, instr, count } = step;
  const [isLongest, isStrict, held, one, left, zero, others] = Array.from({ length: 7 }, b.fresh);
  const end = (): IrInstr[] => {
    const yes = b.fresh();
    return [booleanConst(true, yes), writeSlot(over, yes)];
  };
  return [
    ...isText(b, instr, mode, "longest", isLongest),
    ...isText(b, instr, mode, "strict", isStrict),
    statementIf(
      isLongest,
      [
        readSlot(count, held),
        numberConst(1, one),
        difference(held, one, left),
        writeSlot(count, left),
        numberConst(0, zero),
        booleanOf("f64.lt", zero, left, others),
        statementIf(others, pads(), end()),
      ],
      [statementIf(isStrict, requireEachDone(zipping, index)), ...end()],
    ),
  ];
}

/** One value of each iterator into `values`, or `over` where the mode ends the iteration. */
function collect(zipping: Zipping, padding: IrValueId, values: IrValueId): IrInstr[] {
  const { step, open, length, over } = zipping;
  const { b, instr, what } = step;
  const end = b.slot(`${what} values`, INDEX);
  const visit = (index: IrValueId): IrInstr[] => {
    const [pair, isDone] = [b.fresh(), b.fresh()];
    const { instrs, record } = recordIn(b, pair);
    const pads = (): IrInstr[] => {
      const pad = b.fresh();
      return [...getIndex(b, padding, index, pad), ...appendAt(b, end, values, pad)];
    };
    const takes = (value: IrValueId): IrInstr[] => [createIndex(open, index, pair), ...appendAt(b, end, values, value)];
    return [
      ...getIndex(b, open, index, pair),
      ...b.anyKind(instr, ["null"], pair, isDone),
      statementIf(isDone, pads(), [
        ...takeOut(b, open, index),
        ...instrs,
        ...iteratorStepValue(b, instr, what, record, takes, whereDone(zipping, index, pads)),
      ]),
    ];
  };
  const visitUnlessOver = (index: IrValueId): IrInstr[] => {
    const ended = b.fresh();
    return [readSlot(over, ended, BOOLEAN), statementIf(ended, [], visit(index))];
  };
  const zero = b.fresh();
  return [
    ...emptyArray(b, values, end),
    numberConst(0, zero),
    ...indexLoop(b, `${what} index`, zero, length, visitUnlessOver),
  ];
}

/** What `zip` yields of the collected `values`: their array. */
const asArray = ({ settle }: HelperStep, _source: IrValueId, values: IrValueId): IrInstr[] => settle(values);

/** What `zipKeyed` yields of them: an object without a prototype that has each under its iterator's key. */
function asObject({ b, instr, what, settle }: HelperStep, source: IrValueId, values: IrValueId): IrInstr[] {
  const keys = argumentOf(b, source, 3);
  const [object, zero, length] = [b.fresh(), b.fresh(), b.fresh()];
  const define = (index: IrValueId): IrInstr[] => {
    const [key, value] = [b.fresh(), b.fresh()];
    return [
      ...getIndex(b, keys.value, index, key),
      ...getIndex(b, values, index, value),
      ...createDataProperty(b, object, key, value),
    ];
  };
  return [
    ...keys.instrs,
    realmCall("js.object.create-null", [], object),
    numberConst(0, zero),
    ...listLength(b, instr, values, length),
    ...indexLoop(b, `${what} key`, zero, length, define),
    ...settle(object),
  ];
}

/** The next of the zipped values. */
const pullZipped =
  (finishResults: typeof asArray) =>
  (step: HelperStep, source: IrValueId): IrInstr[] => {
    const { b, instr, what, count, finish } = step;
    const [open, mode, padding] = [argumentOf(b, source, 0), argumentOf(b, source, 1), argumentOf(b, source, 2)];
    const over = b.slot(`${what} over`, { kind: "i32" });
    const [length, held, zero, none, ended, values] = Array.from({ length: 6 }, b.fresh);
    const zipping = { step, open: open.value, mode: mode.value, length, over };
    return [
      ...open.instrs,
      ...mode.instrs,
      ...padding.instrs,
      ...listLength(b, instr, open.value, length),
      readSlot(count, held),
      numberConst(0, zero),
      booleanOf("f64.eq", held, zero, none),
      writeSlot(over, none),
      closingEachOnThrow(b, instr, what, open.value, collect(zipping, padding.value, values)),
      readSlot(over, ended, BOOLEAN),
      statementIf(ended, [closeAll(b, instr, what, open.value), ...finish()], finishResults(step, source, values)),
    ];
  };

export const ZIP_PULLS = { zip: pullZipped(asArray), zipKeyed: pullZipped(asObject) };
