// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8114) Array iterators (§23.1.5) in the dynamic-value legalization: Array.prototype's and %TypedArray%.prototype's
 * `keys`, `values` and `entries` create one over the object their receiver step gives (CreateArrayIterator), and
 * %ArrayIteratorPrototype%.next steps it (`dynamic-iterator-objects.ts`) over the indices below the length. A step
 * follows ES2015's %ArrayIteratorPrototype%.next (§22.1.5.2.1): the index advances before the element's Get, so a Get
 * that throws leaves the next step at the next index (the current closure-based algorithm would complete), and an
 * exhausted iterator reads no length again (V8 re-reads an array-like's).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IterationKind } from "./builtin-prototype-keys.js";
import type { BuiltinCall, InPlaceCall } from "./builtin-method-algorithms.js";
import { byIndexedFamily, iteratedLength, type ElementsOf } from "./dynamic-array-like.js";
import { getIndex } from "./dynamic-index-operations.js";
import { createIteratorObject, iteratorObjectNext, type IterationSource } from "./dynamic-iterator-objects.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { F64, booleanOf } from "./dynamic-value-types.js";

type Algorithm = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];

/**
 * The method `kind` of the prototype whose receiver step `elementsOf` gives (ToObject, or ValidateTypedArray):
 * CreateArrayIterator (§23.1.5.1) of the object it answers. A String receiver is the run-time abort: the realm reads
 * no String object's indices through [[Get]].
 */
export const arrayIteratorMethod =
  (kind: IterationKind, elementsOf: ElementsOf): Algorithm =>
  (b, call, result) =>
    elementsOf(b, call, kind).receive(
      (object) => (r) => createArrayIterator(b, object, kind, r),
      result,
      (r) => b.abort(call.instr, `Array.prototype.${kind} of a String`, r),
    );

/** CreateArrayIterator(`object`, `kind`) (§23.1.5.1) into `result`. */
export const createArrayIterator = (
  b: ObjectStaticBuilders,
  object: IrValueId,
  kind: IterationKind,
  result: IrValueId,
): IrInstr[] => createIteratorObject(b, "Array", object, kind, result);

/** An array iterator's values: the index while it is below the length of `object`'s family, and its element. */
const ARRAY_SOURCE: IterationSource = {
  family: "Array",
  seek: (b, instr, object, index) => {
    const [end, found] = [b.fresh(), b.fresh()];
    return {
      position: index,
      found,
      instrs: [
        ...byIndexedFamily(b, object, (family) => (s) => iteratedLength(b, instr, family)(object, s), F64)(end),
        booleanOf("f64.lt", index, end, found),
      ],
    };
  },
  key: (b, instr, _object, index) => (r) => [b.intrinsic(instr, "js.number.box", [index], r)],
  value: (b, _instr, object, index) => (r) => [getIndex(object, index, r)],
};

/** %ArrayIteratorPrototype%.next (§23.1.5.2.1) called on the receiver of `call`, into `result`. */
export const arrayIteratorNext = (b: ObjectStaticBuilders, call: InPlaceCall, result: IrValueId): IrInstr[] =>
  iteratorObjectNext(b, ARRAY_SOURCE, call, result);
