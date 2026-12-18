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
import { constructValue, whereSourceClosure } from "./dynamic-function-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, realmCall, typeError, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { requireOwnSpecies, unlessSymbolProtocol } from "./dynamic-symbol.js";
import { allocated, realmElementOf, type Creation } from "./dynamic-typed-array-elements.js";
import { I32, i32Const, type Arm } from "./dynamic-value-chains.js";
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

/**
 * TypedArrayCreate(`ctor`, «`length`») (§23.2.4.2) where `ctor` passed IsConstructor: a realm TypedArray constructor
 * allocates one of `length` elements, %TypedArray% is its [[Construct]]'s TypeError; any other is constructed with the
 * boxed `length`, then ValidateTypedArray of its result and the TypeError where it holds fewer than `length` elements.
 */
export function typedArrayCreate(b: ObjectStaticBuilders, instr: IrInstr, ctor: IrValueId, length: IrValueId): Arm {
  const constructed: Arm = (r) => {
    const [boxed, object] = [b.fresh(), b.fresh()];
    const checked: Arm = (s) => {
      const [count, short] = [b.fresh(), b.fresh()];
      return [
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
      b.intrinsic(instr, "js.number.box", [length], boxed),
      ...constructValue(b.functionOperations, instr, ctor, [boxed])(object),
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
    return [...realm.instrs, b.branch(realm.found, allocated(length)(realm.element), other, r, CARRIER)];
  };
}

/**
 * `ordinary`, unless `ctor` is a function the realm made (no source closure's layout): %Array%, %Map%, %Promise% and
 * the other built-ins with a @@species answer themselves, whose construction makes no TypedArray (the TypeError), so a
 * built-in other than the TypedArray constructors is the run-time abort.
 */
function unlessBuiltin(b: ObjectStaticBuilders, instr: IrInstr, ctor: IrValueId, ordinary: Arm): Arm {
  const builtin: Arm = (r) => [
    ...b.abort(instr, "TypedArraySpeciesCreate with a built-in constructor", b.fresh()),
    i32Const(-1, r),
  ];
  const operations = b.functionOperations;
  const fn = operations.program.objects.functions
    ? whereSourceClosure(operations, ctor, ordinary, builtin, I32)
    : builtin;
  return (r) =>
    b.splitKinds(
      instr,
      ctor,
      (kind) => kind === "function",
      fn,
      () => ordinary,
      r,
      I32,
    );
}

/**
 * TypedArraySpeciesCreate(`exemplar`, …) (§23.2.4.1) into `result`, by `create` of the element type of
 * SpeciesConstructor(`exemplar`, its own constructor) (§7.3.22): its `constructor` read once; `undefined` is the
 * exemplar's own element type, a realm TypedArray constructor its own (its @@species, %TypedArray%'s getter, answers
 * itself; (#8108) where the program holds Symbols, the run-time abort unless it still does), %TypedArray% the TypeError
 * of its [[Construct]], a built-in the run-time abort (`unlessBuiltin`), any other object has no @@species where the
 * program cannot name `Symbol`, and with one a @@species of its own is the run-time abort (`unlessSymbolProtocol`).
 */
export function typedArraySpeciesCreate(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  exemplar: IrValueId,
  create: Creation,
  result: IrValueId,
): IrInstr[] {
  const [ctor, valid, own] = [b.fresh(), b.fresh(), b.fresh()];
  const read = getNamed(b, exemplar, "constructor", ctor);
  const ownElement: Arm = (r) => [realmCall("js.object.typed-array-element", [exemplar], r)];
  const none: Arm = (r) => [i32Const(-1, r)];
  const fallback: Arm = b.admitted.includes("symbol")
    ? (r) => unlessSymbolProtocol(b, instr, ctor, "species", ownElement, r, I32, ownElement)
    : ownElement;
  const notRealm = unlessAbstract(b, instr, ctor, unlessBuiltin(b, instr, ctor, fallback), I32, none);
  const realmConstructor: Arm = b.admitted.includes("symbol")
    ? (r) => [...requireOwnSpecies(b, instr, ctor), ...none(r)]
    : none;
  const fromConstructor: Arm = (r) => {
    const other = b.fresh();
    const realm = realmElementOf(b, instr, ctor);
    return [
      ...realm.instrs,
      b.branch(realm.found, realmConstructor, notRealm, other, I32),
      { kind: "select", condition: realm.found, whenTrue: realm.element, whenFalse: other, result: r, resultType: I32 },
    ];
  };
  return [
    ...read.instrs,
    read.get,
    ...b.anyKind(instr, ["undefined", "object", "function"], ctor, valid),
    b.branch(
      valid,
      (r) => [
        ...b.splitKinds(
          instr,
          ctor,
          (kind) => kind === "undefined",
          ownElement,
          () => fromConstructor,
          own,
          I32,
        ),
        ...create(own)(r),
      ],
      (r) => typeErrorAnswer(b, instr, "object.constructor is not a constructor", r),
      result,
      CARRIER,
    ),
  ];
}
