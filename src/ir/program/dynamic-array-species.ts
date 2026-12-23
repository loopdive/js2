// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * IsArray and ArraySpeciesCreate(O, length) for the Array.prototype algorithms that build a new array (concat, filter,
 * (#8070) slice).
 * The realm constructs no species: (#7934) where the program can name `Symbol`, a constructor with a `@@species` ends
 * at the run-time abort (`unlessSymbolProtocol`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayBrandOfKind, type BuiltinCall } from "./builtin-method-algorithms.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { getNamedOf } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { liveProxyBase } from "./dynamic-proxy-invocation.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { requireOwnSpecies, unlessSymbolProtocol } from "./dynamic-symbol.js";
import { boxedBoolean } from "./dynamic-value-chains.js";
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
 * ArraySpeciesCreate(`receiver`, `length`) into `result`, where `isArray` is IsArray(`receiver`): an array receiver's
 * `constructor` is read before any element is copied.
 */
export function arraySpeciesCreate(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  isArray: IrValueId,
  length: IrValueId,
  result: IrValueId,
): IrInstr {
  const ordinary = (r: IrValueId) => [realmCall("js.object.create-array", [length], r)];
  const fromConstructor = (r: IrValueId): IrInstr[] => {
    const [ctor, valid] = [b.fresh(), b.fresh()];
    const read = getNamedOf(b, receiver, "constructor", ctor);
    // Without a Symbol only %Array% has an intrinsic @@species, returning itself. Other functions have fixed
    // intrinsic prototype chains, and ordinary object creation cannot link a function as [[Prototype]]
    // (dynamic-object-statics.ts and dynamic-function-operations.ts). Their species is undefined.
    // (#7934) With one, a constructor's @@species decides, which the realm does not construct. (#8108) %Array%'s
    // getter answers %Array% unless the program redefined it; like TypedArraySpeciesCreate's, the check runs only
    // where the program holds Symbols, since `species` is reached only through `constructed`.
    const species = builtinMethodChain(
      b,
      [() => identityTest(b, instr, ARRAY_ID, ctor, (s) => [...requireOwnSpecies(b, instr, ctor), ...ordinary(s)])],
      (s) => unlessSymbolProtocol(b, instr, ctor, "species", ordinary, s, CARRIER, (t) => [carried(ctor, t)]),
      CARRIER,
    );
    const constructed = (s: IrValueId): IrInstr[] =>
      b.answeringProxies.splitKinds(
        instr,
        ctor,
        (kind) => kind === "undefined",
        ordinary,
        () => species,
        s,
        CARRIER,
      );
    return [
      ...read.instrs,
      read.get,
      ...b.anyKind(instr, ["undefined", ...objectKinds(b.admitted)], ctor, valid),
      b.branch(
        valid,
        b.admitted.includes("symbol") ? constructed : ordinary,
        (s) => typeErrorAnswer(b, instr, "object.constructor[Symbol.species] is not a constructor", s),
        r,
        CARRIER,
      ),
    ];
  };
  return b.branch(isArray, fromConstructor, ordinary, result, CARRIER);
}
