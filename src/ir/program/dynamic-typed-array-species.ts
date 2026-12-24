// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8098) The new TypedArray of a %TypedArray% static or method, beside `dynamic-array-species.ts`: TypedArrayCreate
 * (§23.2.4.2) from a constructor `this` (`from`, `of`) and TypedArraySpeciesCreate (§23.2.4.1) from an exemplar
 * (`map`, `filter`, `slice`, `subarray`). A realm TypedArray constructor makes its TypedArray by element type, so it
 * needs no ValidateTypedArray of the result; any other constructor is constructed and its result validated.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND, TYPED_ARRAY_ID } from "./builtin-prototype-keys.js";
import { builtinMethodChain, identityTest, requireBrand } from "./dynamic-builtin-methods.js";
import { constructValue, whereConstructor } from "./dynamic-function-operations.js";
import { requireInBounds } from "./dynamic-array-like.js";
import { unlessBuiltinSpecies } from "./dynamic-array-species.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { constructShared, notAConstructor } from "./dynamic-proxy-invocation.js";
import { getNamed, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { readSpecies, readsSpecies } from "./dynamic-symbol.js";
import { requireSameContentType } from "./dynamic-typed-array-content.js";
import { allocated, realmElementOf, fromBuffer, type Creation } from "./dynamic-typed-array-elements.js";
import { type Arm } from "./dynamic-value-chains.js";
import { crossesRealms, objectKinds } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";

/** `otherwise`, unless `ctor` is %TypedArray%: then its [[Construct]]'s TypeError (§23.2.1.1). */
function unlessAbstract(b: ObjectStaticBuilders, instr: IrInstr, ctor: IrValueId, otherwise: Arm): Arm {
  const abstract: Arm = (r) => typeErrorAnswer(b, instr, "Abstract class TypedArray not directly constructable", r);
  return builtinMethodChain(b, [() => identityTest(b, instr, TYPED_ARRAY_ID, ctor, abstract)], otherwise, CARRIER);
}

/** A length is unboxed. A subarray passes its buffer, boxed byte offset and, unless it follows it, boxed count. */
type CreationArguments = IrValueId | readonly [IrValueId, IrValueId] | readonly [IrValueId, IrValueId, IrValueId];
function creation(b: ObjectStaticBuilders, instr: IrInstr, args: CreationArguments): Creation {
  if (typeof args !== "object") return allocated(args);
  return (element) => (r) => fromBuffer(b, instr, element, args, r);
}

/** `object`, a TypedArray, where it has at least `length` elements; else the TypeError. */
const ofLength =
  (b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, length: IrValueId): Arm =>
  (r) => {
    const [count, short] = [b.fresh(), b.fresh()];
    return [
      realmCall("js.object.typed-array-count", [object], count),
      { kind: "binary", op: "f64.lt", lhs: count, rhs: length, result: short, resultType: BOOLEAN },
      b.branch(
        short,
        (s) => typeErrorAnswer(b, instr, "TypedArrayCreate: the new TypedArray is too short", s),
        (s) => [carried(object, s)],
        r,
        CARRIER,
      ),
    ];
  };

/**
 * TypedArrayCreate (§23.2.4.2) after IsConstructor. Construct a view with the original buffer arguments or
 * an array with one boxed length. Validate a user constructor's result in either case. Only the single length
 * form requires at least that many elements.
 */
export function typedArrayCreate(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  ctor: IrValueId,
  args: CreationArguments,
): Arm {
  const constructed: Arm = (r) => {
    const [boxed, object] = [b.fresh(), b.fresh()];
    const passed =
      typeof args === "object"
        ? { boxing: [], values: args, checked: (s: IrValueId) => [carried(object, s)] }
        : {
            boxing: [b.intrinsic(instr, "js.number.box", [args], boxed)],
            values: [boxed],
            checked: ofLength(b, instr, object, args),
          };
    b.kinds.learn(object, b.functionOperations.objects);
    return [
      ...passed.boxing,
      ...(crossesRealms(b.program)
        ? constructShared(b, instr, ctor, passed.values, notAConstructor(b, instr))
        : constructValue(b.functionOperations, instr, ctor, passed.values))(object),
      ...requireBrand(
        b,
        instr,
        object,
        b.kinds.kindsOf(object),
        REALM_BRAND.typedArray,
        "TypedArrayCreate: the constructor made no TypedArray",
        (s) => [...requireInBounds(b, object), ...passed.checked(s)],
        r,
      ),
    ];
  };
  const other = unlessAbstract(b, instr, ctor, constructed);
  return (r) => {
    const realm = realmElementOf(b, instr, ctor);
    return [...realm.instrs, b.branch(realm.found, creation(b, instr, args)(realm.element), other, r, CARRIER)];
  };
}

/** Read constructor and @@species once in order, and default only for undefined
 * constructor or a nullish species. (#8653) The result's content type is the exemplar's, else the TypeError. */
export function typedArraySpeciesCreate(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  exemplar: IrValueId,
  args: CreationArguments,
  result: IrValueId,
): IrInstr[] {
  const [ctor, valid] = [b.fresh(), b.fresh()];
  const read = getNamed(b, exemplar, "constructor", ctor);
  const create = creation(b, instr, args);
  const fallback: Arm = (r) => {
    const own = b.fresh();
    return [realmCall("js.object.typed-array-element", [exemplar], own), ...create(own)(r)];
  };
  const invalid: Arm = (r) => typeErrorAnswer(b, instr, "object.constructor is not a constructor", r);
  const fromConstructor: Arm = (r) => {
    const realm = realmElementOf(b, instr, ctor);
    const other = (then: Arm) =>
      unlessAbstract(b, instr, ctor, unlessBuiltinSpecies(b, instr, ctor, then, "TypedArraySpeciesCreate"));
    if (!readsSpecies(b))
      return [...realm.instrs, b.branch(realm.found, create(realm.element), other(fallback), r, CARRIER)];
    const checked = b.fresh();
    const keep: Arm = (t) => [carried(ctor, t)];
    return [
      ...realm.instrs,
      b.branch(realm.found, keep, other(keep), checked, CARRIER),
      ...readSpecies(b, instr, checked, fallback, (species) =>
        whereConstructor(b.functionOperations, instr, species, typedArrayCreate(b, instr, species, args), invalid),
      )(r),
    ];
  };
  return [
    ...read.instrs,
    read.get,
    ...b.anyKind(instr, ["undefined", ...objectKinds(b.admitted)], ctor, valid),
    b.branch(
      valid,
      (r) =>
        b.answeringProxies.splitKinds(
          instr,
          ctor,
          (kind) => kind === "undefined",
          fallback,
          () => fromConstructor,
          r,
          CARRIER,
        ),
      invalid,
      result,
      CARRIER,
    ),
    ...requireSameContentType(b, exemplar, result),
  ];
}
