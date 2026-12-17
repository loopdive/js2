// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8114) Array iterators (§23.1.5) in the dynamic-value legalization: Array.prototype's and %TypedArray%.prototype's
 * `keys`, `values` and `entries` create one over the object their receiver step gives (CreateArrayIterator), and
 * %ArrayIteratorPrototype%.next steps it. An array iterator is a realm object branded `REALM_BRAND.arrayIterator`
 * whose private slots (`realm-array-iterator-bodies.ts`) hold [[IteratedObject]], [[ArrayIteratorNextIndex]] and
 * [[ArrayIterationKind]]; the slot of the object holds `null` once the iterator is exhausted, which no iterated object
 * is. A step follows ES2015's %ArrayIteratorPrototype%.next (§22.1.5.2.1): the index advances before the element's Get,
 * so a Get that throws leaves the next step at the next index (the current closure-based algorithm would complete),
 * and an exhausted iterator reads no length again (V8 re-reads an array-like's).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  ARRAY_ITERATION_KINDS,
  ARRAY_ITERATOR_METHODS,
  REALM_BRAND,
  type ArrayIterationKind,
} from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { createDataElement, emptyArray, type ElementsOf } from "./dynamic-array-like.js";
import { branded, requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { elementAt, iteratedLength } from "./dynamic-for-of.js";
import { iterResult } from "./dynamic-generators.js";
import { successor } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { I32, i32Const, type Arm } from "./dynamic-value-chains.js";
import { holdsFamily } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, booleanConst, booleanOf, numberConst } from "./dynamic-value-types.js";

type Algorithm = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];
const [NEXT] = ARRAY_ITERATOR_METHODS;

/**
 * The method `kind` of the prototype whose receiver step `elementsOf` gives (ToObject, or ValidateTypedArray):
 * CreateArrayIterator (§23.1.5.1) of the object it answers. A String receiver is the run-time abort: the realm reads
 * no String object's indices through [[Get]].
 */
export const arrayIteratorMethod =
  (kind: ArrayIterationKind, elementsOf: ElementsOf): Algorithm =>
  (b, call, result) =>
    elementsOf(b, call, kind).receive(
      (object) => (r) =>
        b.selectorCall("js.object.create-array-iterator", [object], ARRAY_ITERATION_KINDS.indexOf(kind), r),
      result,
      (r) => b.abort(call.instr, `Array.prototype.${kind} of a String`, r),
    );

/** The length a step reads of `object`: a TypedArray's [[ArrayLength]], any other's LengthOfArrayLike. */
function lengthOf(b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, result: IrValueId): IrInstr[] {
  const array: Arm = (r) => iteratedLength(b, instr, "array")(object, r);
  if (!holdsFamily(b.program, "typedArray")) return array(result);
  const typed: Arm = (r) => iteratedLength(b, instr, "typedArray")(object, r);
  return branded(b, object, REALM_BRAND.typedArray, typed, array, F64)(result);
}

/** The result a step of the kind `kind` answers at the Number `index` of `object`: the key, the value, or both. */
function kindResult(
  kind: ArrayIterationKind,
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  index: IrValueId,
): Arm {
  const key: Arm = (r) => [b.intrinsic(instr, "js.number.box", [index], r)];
  if (kind === "keys") return key;
  if (kind === "values") return (r) => elementAt(b, object, index, r);
  return (r) => {
    const [boxed, value, zero, one] = Array.from({ length: 4 }, b.fresh);
    return [
      ...key(boxed),
      ...elementAt(b, object, index, value),
      ...emptyArray(b, r),
      numberConst(0, zero),
      ...createDataElement(b, r, zero, boxed),
      numberConst(1, one),
      ...createDataElement(b, r, one, value),
    ];
  };
}

/** {@link kindResult} of the kind the iterator's selector `kind` names, each kind's arm guarded by it; the last one unguarded. */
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
 * %ArrayIteratorPrototype%.next (§23.1.5.2.1) called on the receiver of `call`, into `result`: RequireInternalSlot,
 * then, while the iterator is not exhausted, the length of what it iterates; below it, the index advances and the
 * step answers its kind's result, else the iterator is exhausted.
 */
export function arrayIteratorNext(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const advance = (object: IrValueId, index: IrValueId): IrInstr =>
    realmCall("js.object.array-iterator-advance", [receiver, object, index]);
  const step =
    (object: IrValueId): Arm =>
    (r) => {
      const [index, end, below, none, following, kind, value, done] = Array.from({ length: 8 }, b.fresh);
      const yielded: Arm = (s) => [
        ...successor(b, index, following),
        advance(object, following),
        realmCall("js.object.array-iterator-kind", [receiver], kind),
        ...byKind(b, kind, (each) => kindResult(each, b, instr, object, index))(value),
        booleanConst(false, done),
        ...iterResult(b, instr, value, done, s),
      ];
      const ended: Arm = (s) => [
        { kind: "const", value: { kind: "null", ty: CARRIER }, result: none, resultType: CARRIER },
        advance(none, index),
        ...exhausted(b, instr, s),
      ];
      return [
        realmCall("js.object.array-iterator-index", [receiver], index),
        ...lengthOf(b, instr, object, end),
        booleanOf("f64.lt", index, end, below),
        b.branch(below, yielded, ended, r, CARRIER),
      ];
    };
  const whole: Arm = (r) => {
    const [object, cleared] = [b.fresh(), b.fresh()];
    return [
      realmCall("js.object.array-iterator-object", [receiver], object),
      ...b.anyKind(instr, ["null"], object, cleared),
      b.branch(cleared, (s) => exhausted(b, instr, s), step(object), r, CARRIER),
    ];
  };
  return requireReceiverBrand(b, call, REALM_BRAND.arrayIterator, "Array Iterator", NEXT, whole, result);
}
