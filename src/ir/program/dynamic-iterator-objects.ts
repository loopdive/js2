// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8126) The realm's iterator objects in the dynamic-value legalization: an array iterator (#8114,
 * `dynamic-array-iterators.ts`) and a Map or Set iterator (`dynamic-collection-iterators.ts`) are realm objects of one
 * carrier, branded by their family, whose private slots (`realm-iterator-bodies.ts`) hold the iterated object (`null`
 * once the iterator is exhausted, which no iterated object is), the next index and the iteration kind. Each family's
 * `next` is {@link iteratorObjectNext} over the {@link IterationSource} that says where its next value is.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  ARRAY_ITERATION_KINDS,
  ARRAY_ITERATOR_METHODS,
  ITERATOR_OBJECTS,
  type ArrayIterationKind,
  type IteratorObjectKind,
} from "./builtin-prototype-keys.js";
import type { InPlaceCall } from "./builtin-method-algorithms.js";
import { createDataElement, emptyArray } from "./dynamic-array-like.js";
import { requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { iterResult } from "./dynamic-generators.js";
import { successor } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { i32Const, type Arm } from "./dynamic-value-chains.js";
import { CARRIER, booleanConst, booleanOf, numberConst } from "./dynamic-value-types.js";

const [NEXT] = ARRAY_ITERATOR_METHODS;

/** A new iterator object of `family` over `object`, of the kind `kind`, into `result`. */
export const createIteratorObject = (
  b: ObjectStaticBuilders,
  family: IteratorObjectKind,
  object: IrValueId,
  kind: ArrayIterationKind,
  result: IrValueId,
): IrInstr[] => b.selectorCall(ITERATOR_OBJECTS[family].create, [object], ARRAY_ITERATION_KINDS.indexOf(kind), result);

/** Where the next value of an iterator over `object` is: the next `position` at or after `index`, if one is `found`. */
export interface Seek {
  readonly instrs: IrInstr[];
  readonly position: IrValueId;
  readonly found: IrValueId;
}

/**
 * What a family's `next` reads of the object it iterates: {@link Seek} from the iterator's next index, and the key and
 * the value at a position found.
 */
export interface IterationSource {
  readonly family: IteratorObjectKind;
  readonly seek: (b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, index: IrValueId) => Seek;
  readonly key: (b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, position: IrValueId) => Arm;
  readonly value: (b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, position: IrValueId) => Arm;
}

/** The result of a step of the kind `kind`: the key, the value, or both in a new Array. */
function kindResult(b: ObjectStaticBuilders, kind: ArrayIterationKind, key: Arm, value: Arm): Arm {
  if (kind === "keys") return key;
  if (kind === "values") return value;
  return (r) => {
    const [first, second, zero, one] = Array.from({ length: 4 }, b.fresh);
    return [
      ...key(first),
      ...value(second),
      ...emptyArray(b, r),
      numberConst(0, zero),
      ...createDataElement(b, r, zero, first),
      numberConst(1, one),
      ...createDataElement(b, r, one, second),
    ];
  };
}

/** `arm` of the kind the iterator's selector `kind` names, each kind's arm guarded by it; the last one unguarded. */
function byKind(b: ObjectStaticBuilders, kind: IrValueId, arm: (kind: ArrayIterationKind) => Arm): Arm {
  const [last, ...rest] = [...ARRAY_ITERATION_KINDS].reverse();
  return rest.reduce<Arm>(
    (otherwise, each) => (r) => {
      const [code, is] = [b.fresh(), b.fresh()];
      return [
        i32Const(ARRAY_ITERATION_KINDS.indexOf(each), code),
        booleanOf("i32.eq", kind, code, is),
        b.branch(is, arm(each), otherwise, r, CARRIER),
      ];
    },
    arm(last!),
  );
}

/** CreateIterResultObject(`undefined`, true) into `result`. */
function exhausted(b: ObjectStaticBuilders, instr: IrInstr, result: IrValueId): IrInstr[] {
  const [value, done] = [b.fresh(), b.fresh()];
  return [
    b.intrinsic(instr, "js.value.undefined", [], value),
    booleanConst(true, done),
    ...iterResult(b, instr, value, done, result),
  ];
}

/**
 * `next` of the iterator objects of `source`'s family called on the receiver of `call`, into `result`:
 * RequireInternalSlot, then, while the iterator is not exhausted, the source's seek from the next index; at a position
 * found the index moves past it and the step answers its kind's result, else the iterator is exhausted.
 */
export function iteratorObjectNext(
  b: ObjectStaticBuilders,
  source: IterationSource,
  call: InPlaceCall,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver } = call;
  const advance = (object: IrValueId, index: IrValueId): IrInstr =>
    realmCall("js.object.iterator-advance", [receiver, object, index]);
  const step =
    (object: IrValueId): Arm =>
    (r) => {
      const [index, none, following, kind, value, done] = Array.from({ length: 6 }, b.fresh);
      const next = source.seek(b, instr, object, index);
      const yielded: Arm = (s) => [
        ...successor(b, next.position, following),
        advance(object, following),
        realmCall("js.object.iterator-kind", [receiver], kind),
        ...byKind(b, kind, (each) =>
          kindResult(
            b,
            each,
            source.key(b, instr, object, next.position),
            source.value(b, instr, object, next.position),
          ),
        )(value),
        booleanConst(false, done),
        ...iterResult(b, instr, value, done, s),
      ];
      const ended: Arm = (s) => [
        { kind: "const", value: { kind: "null", ty: CARRIER }, result: none, resultType: CARRIER },
        advance(none, index),
        ...exhausted(b, instr, s),
      ];
      return [
        realmCall("js.object.iterator-index", [receiver], index),
        ...next.instrs,
        b.branch(next.found, yielded, ended, r, CARRIER),
      ];
    };
  const whole: Arm = (r) => {
    const [object, cleared] = [b.fresh(), b.fresh()];
    return [
      realmCall("js.object.iterator-object", [receiver], object),
      ...b.anyKind(instr, ["null"], object, cleared),
      b.branch(cleared, (s) => exhausted(b, instr, s), step(object), r, CARRIER),
    ];
  };
  const { brand, tag } = ITERATOR_OBJECTS[source.family];
  return requireReceiverBrand(b, call, brand, tag, NEXT, whole, result);
}
