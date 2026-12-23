// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8361) An iterator helper object (§27.1.2.1) in the dynamic-value legalization: a realm iterator object
 * (`realm-iterator-bodies.ts`) whose kind is what made it (`HELPER_OBJECT_KINDS`). Its object slot holds its state, the
 * argument vector « inner, source » while it is suspended, `undefined` while it executes and `null` once it is
 * completed. `inner` is the record of the iterator its values come from, itself a vector « iterator, next », or `null`
 * before the first; `source` and the count in the index slot are its kind's own.
 */
import { HELPER_OBJECT_KINDS, type HelperObjectKind } from "../../shared/contracts/iterator-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { LAZY_ITERATOR_OBJECTS } from "./builtin-prototype-keys.js";
import type { RecordRead } from "./dynamic-iterator-protocol.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentOf, vectorOf } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { nullConst } from "./dynamic-value-types.js";

/** One `next` of a helper object, whose loop runs steps until one yields a value or finishes. */
export interface HelperStep {
  readonly b: ObjectStaticBuilders;
  readonly instr: IrInstr;
  /** The slots of the count and of the inner iterator's record, or `null`. */
  readonly count: number;
  readonly inner: number;
  /** The step yields `value`. */
  readonly settle: (value: IrValueId) => IrInstr[];
  /** The step ends the iteration. */
  readonly finish: () => IrInstr[];
}

/** A new helper object of `kind` over `source`, whose count is 0. */
export const helperObject =
  (b: ObjectStaticBuilders, instr: IrInstr, kind: HelperObjectKind, source: IrValueId): Arm =>
  (r) => {
    const [none, state] = [b.fresh(), b.fresh()];
    return [
      nullConst(none),
      ...vectorOf(b, [none, source], state),
      ...b.selectorCall(LAZY_ITERATOR_OBJECTS.helper.create, [state], HELPER_OBJECT_KINDS.indexOf(kind), r),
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
