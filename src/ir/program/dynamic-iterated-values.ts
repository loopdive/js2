// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8097) The values a built-in iterates: GetIterator (`dynamic-for-of.ts`) finds the iterator in one of many branches, by
 * the kind of the iterable, its method and the default iterators the program holds. (#9023) Each branch only leaves the
 * record ({@link writeRecord}), and one loop per family follows them all: a step of the protocol tests `next` for every
 * iterator the program holds, which is too long to write in each branch.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { withDenseLength } from "./dense-lengths.js";
import { iteratedLength, type IndexedFamily } from "./dynamic-array-like.js";
import type { Iterated, IteratedFamily } from "./dynamic-for-of.js";
import { getIndex } from "./dynamic-index-operations.js";
import { readSlot, slotLoop, successor, writeSlot } from "./dynamic-index-loop.js";
import { closingDefaultIterator, forEachIteratorValue, type ValueStep } from "./dynamic-iterator-protocol.js";
import {
  byFamilyOf,
  FAMILY_CODES,
  familyTest,
  openRecord,
  readRecord,
  recordSlots,
  writeConst,
  writeRecord,
} from "./dynamic-iterator-record.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { i32Const, type Arm } from "./dynamic-value-chains.js";
import { objectKinds } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, numberConst } from "./dynamic-value-types.js";

/**
 * (#10025) What a consumer that only collects the values does with the first `end` elements of the array `source` at once,
 * or else `steps`, one by one.
 */
export type AtOnce = (source: IrValueId, end: IrValueId, steps: IrInstr[]) => IrInstr[];

/** The loop that runs `step` on each value an iteration yields, unless `atOnce` took all of them. */
export type ValueLoop = (step: ValueStep, atOnce?: AtOnce) => IrInstr[];

/** What a built-in does with an iterable: `begin` before its iterator is asked for, then its answer over the values. */
export interface IterableConsumer {
  readonly begin?: () => IrInstr[];
  readonly over: (values: ValueLoop) => Arm;
}

/** The branches that look for an iterator: `opened` takes the one found, `lacking` the object read as an array-like. */
export type Search = (opened: Iterated, lacking: (object: Arm) => Arm) => Arm;

/**
 * The values of `object` as its default array iterator yields them: on each step LengthOfArrayLike (`length`), then
 * Get of the index while it is below; the index lives in the slot `${what} index`. What `step` throws closes the
 * iterator (`closingDefaultIterator`).
 */
const indexedValues =
  (b: ObjectStaticBuilders, instr: IrInstr, what: string, object: IrValueId, family: IndexedFamily): ValueLoop =>
  (step, atOnce) => {
    const zero = b.fresh();
    const below = (index: IrValueId, inside: IrValueId): IrInstr[] => {
      const end = b.fresh();
      return [
        ...iteratedLength(b, instr, family)(object, end),
        { kind: "binary", op: "f64.lt", lhs: index, rhs: end, result: inside, resultType: BOOLEAN },
      ];
    };
    const steps = [
      numberConst(0, zero),
      ...slotLoop(b, b.slot(`${what} index`, { kind: "f64" }), zero, below, (index, next) => {
        const value = b.fresh();
        return [
          ...getIndex(b, object, index, value),
          ...closingDefaultIterator(b, instr, what, step(value, index)),
          ...successor(b, index, next),
        ];
      }),
    ];
    if (atOnce === undefined || family !== "array") return steps;
    return withDenseLength(b, object, (end) => atOnce(object, end, steps));
  };

/**
 * `consumer`'s answer over the values of `iterable`, for `what`, where `search` finds an iterator, else `arrayLike` of
 * the object it leaves.
 */
export function overIterable(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  iterable: IrValueId,
  search: Search,
  { begin = () => [], over }: IterableConsumer,
  arrayLike?: (object: IrValueId) => Arm,
): Arm {
  return (result) => {
    const slots = recordSlots(b, what);
    const found = new Set<IteratedFamily>();
    let lacks = false;
    const opened: Iterated = (family, record) => (r) => {
      found.add(family);
      return [...begin(), ...writeRecord(b, slots, iterable)(family, record)(r)];
    };
    const lacking =
      (object: Arm): Arm =>
      (r) => {
        lacks = true;
        return [
          ...writeConst(b, slots.family, (code) => i32Const(FAMILY_CODES.arrayLike, code)),
          ...object(r),
          writeSlot(slots.iterator, r),
        ];
      };
    const searched = search(opened, lacking)(b.fresh());
    const loop = (family: IteratedFamily, ...[step, atOnce]: Parameters<ValueLoop>): IrInstr[] => {
      if (family !== "iterator") return indexedValues(b, instr, what, iterable, family)(step, atOnce);
      const { record, instrs } = readRecord(b, slots);
      b.kinds.learn(record.iterator, objectKinds(b.admitted));
      return [...instrs, ...forEachIteratorValue(b, instr, what, record, step)];
    };
    // Where every branch throws or aborts, no loop follows.
    const families = [...found];
    const values: ValueLoop = (...consumer) =>
      families.length === 0 ? [] : byFamilyOf(b, slots, families, (family) => loop(family, ...consumer));
    if (arrayLike === undefined || !lacks) return [...searched, ...over(values)(result)];
    const object = b.fresh();
    const { instrs, is } = familyTest(b, slots)(FAMILY_CODES.arrayLike);
    const read: Arm = (r) => [readSlot(slots.iterator, object, CARRIER), ...arrayLike(object)(r)];
    return [...searched, ...instrs, b.branch(is, read, over(values), result, CARRIER)];
  };
}

/**
 * The step of `consumer` for each value `iterable` yields (GetIterator, then IteratorStepValue until done), for `what`: a
 * default iterator's walk over indices or a program iterator's protocol, whose step closes it where it throws.
 */
export function forEachIterated(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  iterable: IrValueId,
  what: string,
  ...consumer: Parameters<ValueLoop>
): IrInstr[] {
  const search: Search = (opened) => (r) => openRecord(b, instr, iterable, what, opened, r);
  const over: IterableConsumer["over"] = (values) => (r) => [
    ...values(...consumer),
    b.intrinsic(instr, "js.value.undefined", [], r),
  ];
  return overIterable(b, instr, what, iterable, search, { over })(b.fresh());
}
