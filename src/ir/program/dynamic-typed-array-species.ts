// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8098) The new TypedArray of a %TypedArray% static or method, beside `dynamic-array-species.ts`: TypedArrayCreate
 * (§23.2.4.2) from a constructor `this` (`from`, `of`) and TypedArraySpeciesCreate (§23.2.4.1) from an exemplar
 * (`map`, `filter`, `slice`, `subarray`). A realm TypedArray constructor makes its TypedArray by element type, so it
 * needs no ValidateTypedArray of the result; any other constructor is constructed and its result validated.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import { unlessAbstract } from "./dynamic-abstract-constructors.js";
import { requireBrand } from "./dynamic-builtin-methods.js";
import { constructValue, whereConstructor } from "./dynamic-function-operations.js";
import { requireInBounds, requireMutable } from "./dynamic-array-like.js";
import { unlessBuiltinSpecies } from "./dynamic-array-species.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { constructInCalleesRealm } from "./dynamic-proxy-invocation.js";
import { getNamed, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { mayDefineUnder, readSpecies, readsSpecies } from "./dynamic-symbol.js";
import { requireSameContentType } from "./dynamic-typed-array-content.js";
import { allocated, fromBuffer, ofSameType, realmElementOf, type Creation } from "./dynamic-typed-array-elements.js";
import { type Arm } from "./dynamic-value-chains.js";
import { objectKinds } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";

/** A length is unboxed. A subarray passes its buffer, boxed byte offset and, unless it follows it, boxed count. */
type CreationArguments = IrValueId | readonly [IrValueId, IrValueId] | readonly [IrValueId, IrValueId, IrValueId];
function creation(b: ObjectStaticBuilders, instr: IrInstr, args: CreationArguments): Creation {
  if (typeof args !== "object") return allocated(args);
  return (element) => (r) => fromBuffer(b, instr, element, args, r);
}

/** `create` of its element type where `ctor` is a TypedArray constructor of the realm, else `other`. */
const whereRealmConstructor =
  (b: ObjectStaticBuilders, instr: IrInstr, ctor: IrValueId, create: Creation, other: Arm): Arm =>
  (r) => {
    const realm = realmElementOf(b, instr, ctor);
    return [...realm.instrs, b.branch(realm.found, create(realm.element), other, r, CARRIER)];
  };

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
            checked: (s: IrValueId) => [...requireMutable(b, object), ...ofLength(b, instr, object, args)(s)],
          };
    b.kinds.learn(object, b.functionOperations.objects);
    return [
      ...passed.boxing,
      ...constructInCalleesRealm(
        b,
        instr,
        ctor,
        passed.values,
        constructValue(b.functionOperations, instr, ctor, passed.values),
      )(object),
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
  return whereRealmConstructor(b, instr, ctor, creation(b, instr, args), unlessAbstract(b, instr, ctor, constructed));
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
  const fallback = ofSameType(b, exemplar, create);
  const invalid: Arm = (r) => typeErrorAnswer(b, instr, "object.constructor is not a constructor", r);
  const ofRealm = (other: Arm): Arm => whereRealmConstructor(b, instr, ctor, create, other);
  // Without a Symbol in the program, a built-in's @@species is the built-in itself and any other constructor's is absent.
  const byIdentity = (): Arm => {
    const guarded = unlessBuiltinSpecies(b, instr, ctor, fallback, "TypedArraySpeciesCreate");
    return ofRealm(unlessAbstract(b, instr, ctor, guarded));
  };
  // A built-in species that makes no TypedArray is a TypeError, whether the realm's [[Call]] constructs it or throws.
  const bySpecies = (): Arm => {
    const byKey = readSpecies(b, instr, ctor, fallback, (species) =>
      whereConstructor(b.functionOperations, instr, species, typedArrayCreate(b, instr, species, args), invalid),
    );
    // (#9842) A realm constructor's getter answers it unless the program, which then reaches its key, redefined it.
    return mayDefineUnder(b, "species") ? byKey : ofRealm(byKey);
  };
  const fromConstructor = readsSpecies(b) ? bySpecies() : byIdentity();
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
