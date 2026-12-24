// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * IsArray and ArraySpeciesCreate(O, length) for the Array.prototype algorithms that build a new array (concat, filter,
 * map, (#8070) slice).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayBrandOfKind, type BuiltinCall } from "./builtin-method-algorithms.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { constructValue, whereConstructor, whereSourceClosure } from "./dynamic-function-operations.js";
import { getNamedOf } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { liveProxyBase } from "./dynamic-proxy-invocation.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { readSpecies, readsSpecies } from "./dynamic-symbol.js";
import { boxedBoolean, type Arm } from "./dynamic-value-chains.js";
import { objectKinds, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, carried } from "./dynamic-value-types.js";

/** The realm's %Array%, the constructor whose species is ArrayCreate. */
export const ARRAY_ID = "%Array%";

/**
 * §7.2.2 IsArray(`value`) into the Boolean `answer`: the realm's array brand, (#8541) of a proxy its last target's;
 * (#8254) a revoked proxy on the way there throws.
 */
export function isArrayValue(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, answer: IrValueId): IrInstr[] {
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind !== "proxy") return arrayBrandOfKind(b, value, kind)(r);
    const { base, instrs } = liveProxyBase(b, instr, value, "IsArray");
    return [...instrs, ...isArrayValue(b, instr, base, r)];
  };
  return b.answeringProxies.kindChain(instr, value, answer, arm, b.kinds.kindsOf(value), BOOLEAN);
}

/** (#7352) §23.1.2.2 Array.isArray: IsArray of the call's first argument. */
export const isArray = (b: ObjectStaticBuilders, { instr, args: [value] }: BuiltinCall, result: IrValueId) =>
  boxedBoolean(
    b,
    instr,
    (r) => (value === undefined ? [booleanConst(false, r)] : isArrayValue(b, instr, value, r)),
    result,
  );

/**
 * The object `made` constructs to define elements on; a Proxy is the run-time abort of `operation`: the realm's define
 * of an element does not call its `defineProperty` trap.
 */
function unlessProxyMade(b: ObjectStaticBuilders, instr: IrInstr, made: Arm, operation: string): Arm {
  if (b.memberAccess.proxies === undefined) return made;
  return (r) => {
    const object = b.fresh();
    const proxy: Arm = (s) => b.abort(instr, `${operation} constructing a Proxy`, s);
    return [
      ...made(object),
      ...b.answeringProxies.splitKinds(
        instr,
        object,
        (kind) => kind === "proxy",
        proxy,
        () => (s) => [carried(object, s)],
        r,
        CARRIER,
      ),
    ];
  };
}

/** Construction by a species of a function the realm made is the abort of `operation`: its [[Call]] is no [[Construct]]. */
export const abortsBuiltinSpecies =
  (b: ObjectStaticBuilders, instr: IrInstr, operation: string): Arm =>
  (r) =>
    b.abort(instr, `${operation} with a built-in constructor`, r);

/** `ordinary` of the constructor `ctor`, unless it is a function the realm made (no source closure's layout): `builtin`. */
export function unlessBuiltinSpecies(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  ctor: IrValueId,
  ordinary: Arm,
  builtin: Arm,
): Arm {
  const operations = b.functionOperations;
  const fn = operations.program.objects.functions ? whereSourceClosure(operations, ctor, ordinary, builtin) : builtin;
  return (r) =>
    b.answeringProxies.splitKinds(
      instr,
      ctor,
      (kind) => kind === "function",
      fn,
      () => ordinary,
      r,
      CARRIER,
    );
}

/**
 * ArraySpeciesCreate(`receiver`, `length`) into `result`, where `isArray` is IsArray(`receiver`): an array receiver's
 * `constructor` is read before any element is copied, then its @@species where a constructor may have one other than
 * %Array%'s own (`readsSpecies`), which is constructed with the length.
 */
export function arraySpeciesCreate(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  isArray: IrValueId,
  length: IrValueId,
  result: IrValueId,
): IrInstr {
  const ordinary: Arm = (r) => [realmCall("js.object.create-array", [length], r)];
  const notConstructor: Arm = (r) =>
    typeErrorAnswer(b, instr, "object.constructor[Symbol.species] is not a constructor", r);
  const whereArrayElse = (ctor: IrValueId, array: Arm, otherwise: Arm): Arm =>
    builtinMethodChain(b, [() => identityTest(b, instr, ARRAY_ID, ctor, array)], otherwise, CARRIER);
  const constructed =
    (species: IrValueId): Arm =>
    (r) => {
      const boxed = b.fresh();
      return [
        b.intrinsic(instr, "js.number.box", [length], boxed),
        ...unlessProxyMade(
          b,
          instr,
          constructValue(b.functionOperations, instr, species, [boxed]),
          "ArraySpeciesCreate",
        )(r),
      ];
    };
  const fromSpecies = (ctor: IrValueId): Arm => {
    const bySpecies = readSpecies(b, instr, ctor, ordinary, (species) => {
      // (#8897) A built-in without a [[Construct]] (`parseInt`) is the TypeError.
      const builtin = whereConstructor(
        b.functionOperations,
        instr,
        species,
        abortsBuiltinSpecies(b, instr, "ArraySpeciesCreate"),
        notConstructor,
      );
      return whereArrayElse(species, ordinary, unlessBuiltinSpecies(b, instr, species, constructed(species), builtin));
    });
    // (#8108) %Array%'s getter answers %Array% unless the program, which then holds Symbols, redefined it.
    return b.admitted.includes("symbol") ? bySpecies : whereArrayElse(ctor, ordinary, bySpecies);
  };
  const fromConstructor: Arm = (r) => {
    const [ctor, valid] = [b.fresh(), b.fresh()];
    const read = getNamedOf(b, receiver, "constructor", ctor);
    const defined: Arm = (s) =>
      b.answeringProxies.splitKinds(
        instr,
        ctor,
        (kind) => kind === "undefined",
        ordinary,
        () => fromSpecies(ctor),
        s,
        CARRIER,
      );
    return [
      ...read.instrs,
      read.get,
      ...b.anyKind(instr, ["undefined", ...objectKinds(b.admitted)], ctor, valid),
      b.branch(valid, readsSpecies(b) ? defined : ordinary, notConstructor, r, CARRIER),
    ];
  };
  return b.branch(isArray, fromConstructor, ordinary, result, CARRIER);
}
