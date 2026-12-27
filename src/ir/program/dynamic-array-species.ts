// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * IsArray and ArraySpeciesCreate(O, length) for the Array.prototype algorithms that build a new array (concat, filter,
 * map, (#8070) slice).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayBrandOfKind, type BuiltinCall } from "./builtin-method-algorithms.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { whereConstructor, whereSourceClosure } from "./dynamic-function-operations.js";
import { getNamedOf } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { constructShared, constructSpecies, liveProxyBase } from "./dynamic-proxy-invocation.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { mayDefineUnder, readProxySpecies, readsSpecies } from "./dynamic-symbol.js";
import { boxedBoolean, type Arm } from "./dynamic-value-chains.js";
import { crossesRealms, objectKinds, sharesConverting, type CarrierKind } from "./dynamic-value-kinds.js";
import { sharedCall, type SharedFunction } from "./shared-function-family.js";
import { BOOLEAN, CARRIER, booleanConst } from "./dynamic-value-types.js";

/** The realm's %Array%, the constructor whose species is ArrayCreate. */
export const ARRAY_ID = "%Array%";
const STRING_ID = "%String%";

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
 * `ordinary` of the constructor `ctor`, unless it is a function the realm made (no source closure's layout): the
 * TypeError where that is no constructor, else `construct`, or the run-time abort of `operation` where that is left out,
 * as the realm's [[Call]] of it is no [[Construct]].
 */
export function unlessBuiltinSpecies(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  ctor: IrValueId,
  ordinary: Arm,
  operation: string,
  construct: Arm = (r) => b.abort(instr, `${operation} with a built-in constructor`, r),
): Arm {
  const operations = b.functionOperations;
  const builtin = whereConstructor(operations, instr, ctor, construct, (r) =>
    typeErrorAnswer(b, instr, "object.constructor[Symbol.species] is not a constructor", r),
  );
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

/** (#8781) The helper symbol of whether a value is its own realm's %Array% ({@link realmArray}). */
export const REALM_ARRAY_HELPER = "__ir_realm_array";

/** (#8781) The shared function of {@link realmArray}, if `symbol` names it: it runs in its value's realm. */
export const sharedRealmArray = (symbol: string): SharedFunction | undefined =>
  symbol === REALM_ARRAY_HELPER
    ? { name: "__realm_array", parameters: ["value"], result: BOOLEAN, realmOfParameter: 0 }
    : undefined;

/** (#8781) The body of the shared function: whether its operand is the running realm's %Array%. */
export function realmArray(b: ObjectStaticBuilders, call: Extract<IrInstr, { kind: "call" }>): IrInstr[] {
  const test = identityTest(b, call, ARRAY_ID, call.args[0]!, (r) => [booleanConst(true, r)]);
  return [...test.instrs, b.branch(test.cond, test.answer, (r) => [booleanConst(false, r)], call.result!, BOOLEAN)];
}

/** (#8781) `then` where `ctor` is the %Array% of the realm it belongs to, else `otherwise`. */
const whereRealmArray =
  (b: ObjectStaticBuilders, instr: IrInstr, ctor: IrValueId, then: Arm, otherwise: Arm): Arm =>
  (r) => {
    const test = b.fresh();
    return [sharedCall(instr, REALM_ARRAY_HELPER, [ctor], test, BOOLEAN), b.branch(test, then, otherwise, r, CARRIER)];
  };

/**
 * ArraySpeciesCreate(`receiver`, `length`) into `result`, where `isArray` is IsArray(`receiver`): an array receiver's
 * `constructor` is read before any element is copied, then its @@species where a constructor may have one other than
 * %Array%'s own (`readsSpecies`), which is constructed with the length: (#9073) a proxy by its [[Construct]]. What it
 * constructs may be a proxy too, on which the algorithms define the elements by its trap (`speciesElement`).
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
  const whereArrayElse = (ctor: IrValueId, array: Arm, otherwise: Arm): Arm =>
    builtinMethodChain(b, [() => identityTest(b, instr, ARRAY_ID, ctor, array)], otherwise, CARRIER);
  const constructedBy =
    (construct: typeof constructSpecies, species: IrValueId): Arm =>
    (r) => {
      const boxed = b.fresh();
      return [b.intrinsic(instr, "js.number.box", [length], boxed), ...construct(b, instr, species, [boxed])(r)];
    };
  const byBuiltin = (species: IrValueId): Arm => {
    // The definition of an element does not see the characters of a String object, which refuse it.
    const string = () =>
      identityTest(b, instr, STRING_ID, species, (r) => b.abort(instr, "ArraySpeciesCreate with String", r));
    const tests = b.program.objects.wrappers.has("String") ? [string] : [];
    return builtinMethodChain(b, tests, constructedBy(constructShared, species), CARRIER);
  };
  const bySpeciesConstructor = (species: IrValueId): Arm =>
    unlessBuiltinSpecies(
      b,
      instr,
      species,
      constructedBy(constructSpecies, species),
      "ArraySpeciesCreate",
      sharesConverting(b.program) ? byBuiltin(species) : undefined,
    );
  const fromSpecies = (ctor: IrValueId): Arm => {
    const bySpecies = readProxySpecies(b, instr, ctor, ordinary, (species) =>
      whereArrayElse(species, ordinary, bySpeciesConstructor(species)),
    );
    // (#8108, #9842) %Array%'s getter answers %Array% unless the program, which then reaches its key, redefined it.
    const own = mayDefineUnder(b, "species") ? bySpecies : whereArrayElse(ctor, ordinary, bySpecies);
    // (#8781) Step 5.c: another realm's %Array% is no species constructor.
    return crossesRealms(b.program) ? whereArrayElse(ctor, own, whereRealmArray(b, instr, ctor, ordinary, own)) : own;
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
      b.branch(
        valid,
        readsSpecies(b) ? defined : ordinary,
        (s) => typeErrorAnswer(b, instr, "object.constructor[Symbol.species] is not a constructor", s),
        r,
        CARRIER,
      ),
    ];
  };
  return b.branch(isArray, fromConstructor, ordinary, result, CARRIER);
}
