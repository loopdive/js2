// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8098) The new TypedArray of a %TypedArray% static or method, beside `dynamic-array-species.ts`: TypedArrayCreate
 * (§23.2.4.2) from a constructor `this` (`from`, `of`) and TypedArraySpeciesCreate (§23.2.4.1) from an exemplar
 * (`map`, `filter`, `slice`, `subarray`). A realm TypedArray constructor makes its TypedArray by element type, so it
 * needs no ValidateTypedArray of the result; any other constructor is constructed and its result validated.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { REALM_BRAND, TYPED_ARRAY_ID } from "./builtin-prototype-keys.js";
import { builtinMethodChain, identityTest, requireBrand } from "./dynamic-builtin-methods.js";
import { constructValue, whereConstructor } from "./dynamic-function-operations.js";
import { requireInBounds } from "./dynamic-array-like.js";
import { unlessBuiltinSpecies } from "./dynamic-array-species.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, realmCall, typeError, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { readSpecies, readsSpecies } from "./dynamic-symbol.js";
import { requireSameContentType } from "./dynamic-typed-array-content.js";
import { allocated, realmElementOf, fromBuffer, type Creation } from "./dynamic-typed-array-elements.js";
import { type Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";

/**
 * `otherwise`, unless `ctor` is %TypedArray%: then its [[Construct]]'s TypeError (§23.2.1.1) and `unread`'s value of
 * `resultType`.
 */
function unlessAbstract(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  ctor: IrValueId,
  otherwise: Arm,
  resultType: IrType,
  unread: Arm,
): Arm {
  const abstract: Arm = (r) => [
    ...typeError({ ...b, carrier: CARRIER }, "Abstract class TypedArray not directly constructable"),
    ...unread(r),
  ];
  return builtinMethodChain(b, [() => identityTest(b, instr, TYPED_ARRAY_ID, ctor, abstract)], otherwise, resultType);
}

/** A length is unboxed. A subarray passes its buffer, boxed byte offset and boxed count. */
type CreationArguments = IrValueId | readonly [IrValueId, IrValueId, IrValueId];
function creation(b: ObjectStaticBuilders, instr: IrInstr, args: CreationArguments): Creation {
  if (typeof args !== "object") return allocated(args);
  return (element) => (r) => fromBuffer(b, instr, element, args, r);
}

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
    const checked: Arm = (s) => {
      const valid = requireInBounds(b, object);
      if (typeof args === "object") return [...valid, carried(object, s)];
      const length = args;
      const [count, short] = [b.fresh(), b.fresh()];
      return [
        ...valid,
        realmCall("js.object.typed-array-count", [object], count),
        { kind: "binary", op: "f64.lt", lhs: count, rhs: length, result: short, resultType: BOOLEAN },
        b.branch(
          short,
          (t) => typeErrorAnswer(b, instr, "TypedArrayCreate: the new TypedArray is too short", t),
          (t) => [carried(object, t)],
          s,
          CARRIER,
        ),
      ];
    };
    b.kinds.learn(object, b.functionOperations.objects);
    return [
      ...(typeof args === "object" ? [] : [b.intrinsic(instr, "js.number.box", [args], boxed)]),
      ...constructValue(b.functionOperations, instr, ctor, typeof args === "object" ? args : [boxed])(object),
      ...requireBrand(
        b,
        instr,
        object,
        b.kinds.kindsOf(object),
        REALM_BRAND.typedArray,
        "TypedArrayCreate: the constructor made no TypedArray",
        checked,
        r,
      ),
    ];
  };
  const undefinedAnswer: Arm = (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];
  const other = unlessAbstract(b, instr, ctor, constructed, CARRIER, undefinedAnswer);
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
  const sameContent = requireSameContentType(b, exemplar, result);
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
      unlessAbstract(
        b,
        instr,
        ctor,
        unlessBuiltinSpecies(b, instr, ctor, then, "TypedArraySpeciesCreate"),
        CARRIER,
        (t) => [b.intrinsic(instr, "js.value.undefined", [], t)],
      );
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
    ...b.anyKind(instr, ["undefined", "object", "function"], ctor, valid),
    b.branch(
      valid,
      (r) =>
        b.splitKinds(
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
    ...sameContent,
  ];
}
