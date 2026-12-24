// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8361) An iterator helper object (§27.1.2.1) in the dynamic-value legalization: a realm iterator object
 * (`realm-iterator-bodies.ts`) whose kind is what made it (`HELPER_OBJECT_KINDS`). Its object slot holds its state, the
 * argument vector « inner, source » while it is suspended, `undefined` while it executes and `null` once it is
 * completed. `inner` is the record of the iterator its values come from, itself a vector « iterator, next », `undefined`
 * before the object's first `next` and `null` where there is none after it; `source` and the count in the index slot are
 * its kind's own.
 */
import { HELPER_OBJECT_KINDS, type HelperObjectKind } from "../../shared/contracts/iterator-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { LAZY_ITERATOR_OBJECTS } from "./builtin-prototype-keys.js";
import { createArrayIterator } from "./dynamic-array-iterators.js";
import type { Iterated } from "./dynamic-for-of.js";
import { advanceIterator } from "./dynamic-iterator-objects.js";
import { recordOf, type RecordRead } from "./dynamic-iterator-protocol.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentOf, vectorOf } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import type { ProgramObjects } from "./dynamic-value-kinds.js";

/** One `next` of a helper object, whose loop runs steps until one yields a value or finishes. */
export interface HelperStep {
  readonly b: ObjectStaticBuilders;
  readonly instr: IrInstr;
  /** Names the step in errors and slots. */
  readonly what: string;
  /** The slots of the count and of the inner iterator's record, or `null`. */
  readonly count: number;
  readonly inner: number;
  /** The step yields `value`. */
  readonly settle: (value: IrValueId) => IrInstr[];
  /** The step ends the iteration. */
  readonly finish: () => IrInstr[];
}

/** Whether the source may read the method `name`, which makes an iterator over others. */
export const reachesLazyIterator = (
  { lazyIteratorNames, methodValues }: ProgramObjects,
  name: HelperObjectKind | "from",
): boolean => lazyIteratorNames.has(name) || methodValues.has(name);

/** The kinds of helper objects the source may make. */
export const helperKinds = (objects: ProgramObjects): readonly HelperObjectKind[] =>
  HELPER_OBJECT_KINDS.filter((kind) => reachesLazyIterator(objects, kind));

/** A new helper object of `kind` over `source`, whose count is `count`, or 0. */
export const helperObject =
  (b: ObjectStaticBuilders, instr: IrInstr, kind: HelperObjectKind, source: IrValueId, count?: IrValueId): Arm =>
  (r) => {
    const [unstarted, state] = [b.fresh(), b.fresh()];
    return [
      b.intrinsic(instr, "js.value.undefined", [], unstarted),
      ...vectorOf(b, [unstarted, source], state),
      ...b.selectorCall(LAZY_ITERATOR_OBJECTS.helper.create, [state], HELPER_OBJECT_KINDS.indexOf(kind), r),
      ...(count === undefined ? [] : [advanceIterator(r, state, count)]),
    ];
  };

/** The record the vector `pair` holds. */
export function recordIn(b: ObjectStaticBuilders, pair: IrValueId): RecordRead {
  const [iterator, next] = [argumentOf(b, pair, 0), argumentOf(b, pair, 1)];
  return { record: { iterator: iterator.value, next: next.value }, instrs: [...iterator.instrs, ...next.instrs] };
}

/** The vector of the record `read` answers. */
export const pairOf =
  (b: ObjectStaticBuilders, { instrs, record }: RecordRead): Arm =>
  (r) => [...instrs, ...vectorOf(b, [record.iterator, record.next], r)];

/** GetIterator's {@link pairOf} over `iterable`: an array's or a TypedArray's default iterator has no record, and is made. */
export const openedPair =
  (b: ObjectStaticBuilders, iterable: IrValueId): Iterated =>
  (_family, read) =>
  (result) =>
    pairOf(b, read?.() ?? recordOf(b, (r) => createArrayIterator(b, iterable, "values", r)))(result);
