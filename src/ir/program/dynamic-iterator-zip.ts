// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9054) `Iterator.zip` and `Iterator.zipKeyed` (joint iteration proposal) in the dynamic-value legalization: they read
 * their options, open every iterator and make a helper object of them (`dynamic-zipped-iterators.ts`).
 */
import type { Zip } from "../../shared/contracts/iterator-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Algorithm } from "./builtin-method-algorithms.js";
import { appendAt, emptyArray } from "./dynamic-array-like.js";
import { forEachEnumerableOwn } from "./dynamic-copy-properties.js";
import { forEachIterated, getIterator } from "./dynamic-for-of.js";
import { INDEX, indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { getIndex } from "./dynamic-index-operations.js";
import { flattenable } from "./dynamic-iterator-from.js";
import { helperObject, openedPair, recordIn } from "./dynamic-iterator-helper-object.js";
import { closeIterator, iteratorStepValue, requireObject } from "./dynamic-iterator-protocol.js";
import { computedMemberAccess } from "./dynamic-member-access.js";
import { getNamedOf } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { isText, operand, typeErrorAnswer, vectorOf } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, booleanConst, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { closingEachOnThrow } from "./dynamic-zipped-iterators.js";

const MODES = ["shortest", "longest", "strict"] as const;

/** What the calls of one `Iterator.zip` or `Iterator.zipKeyed` share. */
interface Zipper {
  readonly b: ObjectStaticBuilders;
  readonly instr: IrInstr;
  readonly what: string;
}

const isUndefined = ({ b, instr }: Zipper, value: IrValueId, result: IrValueId): IrInstr[] =>
  b.anyKind(instr, ["undefined"], value, result);

/** The option `mode` of `options`, "shortest" where either is `undefined`; any other value is the TypeError. */
function modeOf(zipper: Zipper, options: IrValueId): Arm {
  const { b, instr, what } = zipper;
  const shortest: Arm = (r) => {
    const text = b.fresh();
    return [b.text(MODES[0], text), carried(text, r)];
  };
  const named: Arm = (r) => {
    const [object, mode, absent] = [b.fresh(), b.fresh(), b.fresh()];
    const read = getNamedOf(b, object, "mode", mode);
    const known = MODES.reduceRight<Arm>(
      (otherwise, name) => (s) => {
        const is = b.fresh();
        return [...isText(b, instr, mode, name, is), b.branch(is, (v) => [carried(mode, v)], otherwise, s, CARRIER)];
      },
      (s) => typeErrorAnswer(b, instr, `${what} mode is not "shortest", "longest" or "strict"`, s),
    );
    return [
      ...requireObject(b, instr, options, `${what} options is not an object`, object),
      ...read.instrs,
      read.get,
      ...isUndefined(zipper, mode, absent),
      b.branch(absent, shortest, known, r, CARRIER),
    ];
  };
  return (r) => {
    const absent = b.fresh();
    return [...isUndefined(zipper, options, absent), b.branch(absent, shortest, named, r, CARRIER)];
  };
}

/** The option `padding` of `options`, an Object or `undefined`, which only the mode "longest" reads. */
function paddingOf(zipper: Zipper, options: IrValueId, isLongest: IrValueId): Arm {
  const { b, instr, what } = zipper;
  const read: Arm = (r) => {
    const [padding, absent] = [b.fresh(), b.fresh()];
    const { instrs, get } = getNamedOf(b, options, "padding", padding);
    const given: Arm = (s) => requireObject(b, instr, padding, `${what} padding is not an object`, s);
    return [
      ...instrs,
      get,
      ...isUndefined(zipper, padding, absent),
      b.branch(absent, (s) => [carried(padding, s)], given, r, CARRIER),
    ];
  };
  return (r) => [b.branch(isLongest, read, (s) => [b.intrinsic(instr, "js.value.undefined", [], s)], r, CARRIER)];
}

/** `steps` for each index below what the slot `count` holds. */
function forEachOpen({ b, what }: Zipper, count: number, steps: (index: IrValueId) => IrInstr[]): IrInstr[] {
  const [zero, length] = [b.fresh(), b.fresh()];
  return [numberConst(0, zero), readSlot(count, length), ...indexLoop(b, `${what} padding`, zero, length, steps)];
}

/** How `zip` or `zipKeyed` walks its iterables, and its padding, one value for each iterator the slot `count` counts. */
interface Inputs {
  readonly each: (zipper: Zipper, iterables: IrValueId, open: (value: IrValueId) => IrInstr[]) => IrInstr[];
  readonly pads: (
    zipper: Zipper,
    padding: IrValueId,
    count: number,
    append: (value: IrValueId) => IrInstr[],
  ) => IrInstr[];
}

/** `zip`: the values of an iterable; the padding is one too, `undefined` once it is done, and closed where it is not. */
const ofIterable: Inputs = {
  each: ({ b, instr, what }, iterables, open) => forEachIterated(b, instr, iterables, what, open),
  pads: (zipper, padding, count, append) => {
    const { b, instr, what } = zipper;
    const more = b.slot(`${what} has padding`, { kind: "i32" });
    const [pair, yes, unclosed] = [b.fresh(), b.fresh(), b.fresh()];
    const { instrs, record } = recordIn(b, pair);
    const appendNone = (): IrInstr[] => {
      const absent = b.fresh();
      return [b.intrinsic(instr, "js.value.undefined", [], absent), ...append(absent)];
    };
    const ends = (): IrInstr[] => {
      const no = b.fresh();
      return [booleanConst(false, no), writeSlot(more, no), ...appendNone()];
    };
    return [
      ...getIterator(b, instr, padding, what, openedPair(b, padding), pair),
      ...instrs,
      booleanConst(true, yes),
      writeSlot(more, yes),
      ...forEachOpen(zipper, count, () => {
        const proceeds = b.fresh();
        const next = iteratorStepValue(b, instr, what, record, append, ends());
        return [readSlot(more, proceeds, BOOLEAN), statementIf(proceeds, next, appendNone())];
      }),
      readSlot(more, unclosed, BOOLEAN),
      statementIf(unclosed, closeIterator(b, instr, what, record.iterator, "normal")),
    ];
  },
};

/** `zipKeyed`: the enumerable own properties of an object that are not `undefined`; the padding is read by `keys`. */
const ofObject = (keys: IrValueId, appendKey: (key: IrValueId) => IrInstr[]): Inputs => ({
  each: (zipper, iterables, open) =>
    forEachEnumerableOwn(zipper.b, zipper.instr, iterables, zipper.what, (value, key) => {
      const absent = zipper.b.fresh();
      return [...isUndefined(zipper, value, absent), statementIf(absent, [], [...appendKey(key), ...open(value)])];
    }),
  pads: (zipper, padding, count, append) => {
    const { b, instr } = zipper;
    return forEachOpen(zipper, count, (index) => {
      const [key, value] = [b.fresh(), b.fresh()];
      const site = { instr, recv: padding, key, mode: { kind: "read" } } as const;
      return [...getIndex(b, keys, index, key), ...computedMemberAccess(b.memberAccess, site, value), ...append(value)];
    });
  },
});

/** `Iterator.zip(iterables, options)` or `Iterator.zipKeyed(iterables, options)`. */
export const iteratorZip =
  (kind: Zip): Algorithm =>
  (b, { instr, args }, result) => {
    const what = `Iterator.${kind}`;
    const zipper = { b, instr, what };
    const [given, options] = [operand(b, instr, args[0]), operand(b, instr, args[1])];
    const [iterables, mode, isLongest, padding] = Array.from({ length: 4 }, b.fresh);
    const [open, pads, keys, unpadded, count, source] = Array.from({ length: 6 }, b.fresh);
    const slot = (list: string): number => b.slot(`${what} ${list}`, INDEX);
    const [opened, padCount, keyCount] = [slot("iterators"), slot("pads"), slot("keys")];
    const isKeyed = kind === "zipKeyed";
    const inputs = isKeyed ? ofObject(keys, (key) => appendAt(b, keyCount, keys, key)) : ofIterable;
    const openOne = (value: IrValueId): IrInstr[] => {
      const pair = b.fresh();
      // What opening one throws closes the iterators before it, and only then the iterable they come from.
      return [
        closingEachOnThrow(b, instr, what, open, [
          ...flattenable(b, instr, what, value, false, pair),
          ...appendAt(b, opened, open, pair),
        ]),
      ];
    };
    const append = (value: IrValueId): IrInstr[] => appendAt(b, padCount, pads, value);
    const fill = forEachOpen(zipper, opened, () => append(padding));
    return [
      ...given.instrs,
      ...options.instrs,
      ...requireObject(b, instr, given.value, `${what} called on non-object`, iterables),
      ...modeOf(zipper, options.value)(mode),
      ...isText(b, instr, mode, "longest", isLongest),
      ...paddingOf(zipper, options.value, isLongest)(padding),
      ...emptyArray(b, open, opened),
      ...emptyArray(b, pads, padCount),
      ...(isKeyed ? emptyArray(b, keys, keyCount) : []),
      closingEachOnThrow(b, instr, what, open, [
        ...inputs.each(zipper, iterables, openOne),
        ...isUndefined(zipper, padding, unpadded),
        statementIf(unpadded, fill, inputs.pads(zipper, padding, opened, append)),
      ]),
      readSlot(opened, count),
      ...vectorOf(b, [open, mode, pads, ...(isKeyed ? [keys] : [])], source),
      ...helperObject(b, instr, kind, source, count)(result),
    ];
  };
