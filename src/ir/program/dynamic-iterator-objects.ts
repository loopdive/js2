// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8126) The realm's iterator objects in the dynamic-value legalization: an array iterator (#8114,
 * `dynamic-array-iterators.ts`), a Map or Set iterator (`dynamic-collection-iterators.ts`), (#8129) a String
 * iterator (`dynamic-string-iterators.ts`) and (#8411) a RegExp String iterator (`regexp-string-iterator.ts`) are
 * realm objects of one carrier, branded by their family, whose private slots (`realm-iterator-bodies.ts`) hold the
 * iterated object (`null` once the iterator is exhausted, which no iterated object is), the next index and the
 * iteration kind. Each family's `next` is {@link iteratorNext} with its step: for an
 * indexed one, {@link iteratorObjectNext} over the {@link IterationSource} that says where its next value is.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  ITERATION_KINDS,
  ITERATOR_OBJECT_METHODS,
  ITERATOR_OBJECTS,
  REALM_BRAND,
  type IterationKind,
  type IteratorObjectKind,
} from "./builtin-prototype-keys.js";
import type { InPlaceCall } from "./builtin-method-algorithms.js";
import { emptyArray } from "./dynamic-array-like.js";
import { createIndex } from "./dynamic-index-operations.js";
import { requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { doneResult, iterResult } from "./dynamic-generators.js";
import { successor } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { i32Const, type Arm } from "./dynamic-value-chains.js";
import { CARRIER, booleanConst, booleanOf, nullConst, numberConst } from "./dynamic-value-types.js";

const [NEXT] = ITERATOR_OBJECT_METHODS;

/** A new iterator object of `family` over `object`, of the kind `kind`, into `result`. */
export const createIteratorObject = (
  b: ObjectStaticBuilders,
  family: IteratorObjectKind,
  object: IrValueId,
  kind: IterationKind,
  result: IrValueId,
): IrInstr[] => b.selectorCall(ITERATOR_OBJECTS[family].create, [object], ITERATION_KINDS.indexOf(kind), result);

/**
 * Where the next value of an iterator over `object` is: the next `position` at or after `index`, if one is `found`,
 * and the index past its value, with what computes it at a position found, where that is not the next position (#8129: a
 * String's code point may span two; #9486: a collection's entries may move).
 */
export interface Seek {
  readonly instrs: IrInstr[];
  readonly position: IrValueId;
  readonly found: IrValueId;
  readonly past?: { readonly index: IrValueId; readonly instrs: IrInstr[] };
}

type Read = (b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, position: IrValueId, end: IrValueId) => Arm;

/**
 * What a family's `next` reads of the object it iterates: {@link Seek} from the iterator's next index, and the key and
 * the value at a position found, whose value ends at `end`. (#8129) A family without a key (a String iterator, which
 * has no [[IterationKind]]) answers the value.
 */
export interface IterationSource {
  readonly family: IteratorObjectKind;
  readonly seek: (b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, index: IrValueId) => Seek;
  readonly key?: Read;
  readonly value: Read;
}

/** The result of a step of the kind `kind`: the key, the value, or both in a new Array. */
function kindResult(b: ObjectStaticBuilders, kind: IterationKind, key: Arm, value: Arm): Arm {
  if (kind === "keys") return key;
  if (kind === "values") return value;
  return (r) => {
    const [first, second, zero, one] = Array.from({ length: 4 }, b.fresh);
    return [
      ...key(first),
      ...value(second),
      ...emptyArray(b, r),
      numberConst(0, zero),
      createIndex(r, zero, first),
      numberConst(1, one),
      createIndex(r, one, second),
    ];
  };
}

/** `arm` of the kind the iterator's selector `kind` names, each kind's arm guarded by it; the last one unguarded. */
function byKind(b: ObjectStaticBuilders, kind: IrValueId, arm: (kind: IterationKind) => Arm): Arm {
  const [last, ...rest] = [...ITERATION_KINDS].reverse();
  return rest.reduce<Arm>(
    (otherwise, each) => (r) => {
      const [code, is] = [b.fresh(), b.fresh()];
      return [
        i32Const(ITERATION_KINDS.indexOf(each), code),
        booleanOf("i32.eq", kind, code, is),
        b.branch(is, arm(each), otherwise, r, CARRIER),
      ];
    },
    arm(last!),
  );
}

/** The index in `ITERATION_KINDS` of the kind of the iterator object `iterator`, an i32 into `result`. */
export const iteratorKind = (iterator: IrValueId, result: IrValueId): IrInstr =>
  realmCall("js.object.iterator-kind", [iterator], result);

/** (#9096) A new iterator object of `family` that goes on where `iterator` is, an exhausted one included. */
export const copyIterator =
  (b: ObjectStaticBuilders, family: IteratorObjectKind, iterator: IrValueId): Arm =>
  (result) => {
    const [object, index, kind] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      realmCall("js.object.iterator-object", [iterator], object),
      realmCall("js.object.iterator-index", [iterator], index),
      iteratorKind(iterator, kind),
      ...byKind(b, kind, (each) => (r) => createIteratorObject(b, family, object, each, r))(result),
      advanceIterator(result, object, index),
    ];
  };

/** A step's value at `position`: the value of a source without a key, else its kind's result. */
function stepValue(
  b: ObjectStaticBuilders,
  { key, value }: IterationSource,
  instr: IrInstr,
  receiver: IrValueId,
  object: IrValueId,
  position: IrValueId,
  end: IrValueId,
): Arm {
  const read = (each: Read) => each(b, instr, object, position, end);
  if (key === undefined) return read(value);
  return (r) => {
    const kind = b.fresh();
    return [iteratorKind(receiver, kind), ...byKind(b, kind, (each) => kindResult(b, each, read(key), read(value)))(r)];
  };
}

/** The object and the index slot of the iterator object `receiver` written. */
export const advanceIterator = (receiver: IrValueId, object: IrValueId, index: IrValueId): IrInstr =>
  realmCall("js.object.iterator-advance", [receiver, object, index]);

/** The steps that make the iterator `receiver` an exhausted one. */
export function exhaust(b: ObjectStaticBuilders, receiver: IrValueId, index: IrValueId): IrInstr[] {
  const none = b.fresh();
  return [nullConst(none), advanceIterator(receiver, none, index)];
}

/** CreateIterResultObject(`undefined`, true) into `result`. */
export function exhausted(b: ObjectStaticBuilders, instr: IrInstr, result: IrValueId): IrInstr[] {
  const value = b.fresh();
  return [b.intrinsic(instr, "js.value.undefined", [], value), ...doneResult(b, instr, value, result)];
}

/**
 * {@link iteratorNext} of `source`'s family: the source's seek from the next index; at a position found the index moves
 * past its value and the step answers its kind's result, else the iterator is exhausted.
 */
export function iteratorObjectNext(
  b: ObjectStaticBuilders,
  source: IterationSource,
  call: InPlaceCall,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver } = call;
  const step =
    (object: IrValueId): Arm =>
    (r) => {
      const [index, following, value, done] = Array.from({ length: 4 }, b.fresh);
      const next = source.seek(b, instr, object, index);
      const yielded: Arm = (s) => {
        const { position, past = { index: following, instrs: successor(b, position, following) } } = next;
        return [
          ...past.instrs,
          advanceIterator(receiver, object, past.index),
          ...stepValue(b, source, instr, receiver, object, position, past.index)(value),
          booleanConst(false, done),
          ...iterResult(b, instr, value, done, s),
        ];
      };
      const ended: Arm = (s) => [...exhaust(b, receiver, index), ...exhausted(b, instr, s)];
      return [
        realmCall("js.object.iterator-index", [receiver], index),
        ...next.instrs,
        b.branch(next.found, yielded, ended, r, CARRIER),
      ];
    };
  return iteratorNext(b, source.family, call, step, result);
}

/**
 * `next` of the iterator objects of `family` called on the receiver of `call`, into `result`: RequireInternalSlot, then
 * `step` over the iterated object while the iterator is not exhausted.
 */
export function iteratorNext(
  b: ObjectStaticBuilders,
  family: IteratorObjectKind,
  call: InPlaceCall,
  step: (object: IrValueId) => Arm,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver } = call;
  const whole: Arm = (r) => {
    const [object, cleared] = [b.fresh(), b.fresh()];
    return [
      realmCall("js.object.iterator-object", [receiver], object),
      ...b.anyKind(instr, ["null"], object, cleared),
      b.branch(cleared, (s) => exhausted(b, instr, s), step(object), r, CARRIER),
    ];
  };
  const { brand, tag } = ITERATOR_OBJECTS[family];
  return requireReceiverBrand(b, call, REALM_BRAND[brand], tag, NEXT, whole, result);
}
