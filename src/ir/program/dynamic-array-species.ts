// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * IsArray and ArraySpeciesCreate(O, length) for the Array.prototype algorithms that build a new array (concat, filter,
 * (#8070) slice).
 * The realm constructs no species: (#7934) where the program can name `Symbol`, a constructor with a `@@species` ends
 * at the run-time abort (`unlessSymbolProtocol`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayBrandOfKind } from "./builtin-method-algorithms.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { requireOwnSpecies, unlessSymbolProtocol } from "./dynamic-symbol.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";

/** The realm's %Array%, the constructor whose species is ArrayCreate. */
export const ARRAY_ID = "%Array%";

/** IsArray(`value`) into the Boolean `answer`. */
export const isArrayValue = (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, answer: IrValueId) =>
  b.kindChain(instr, value, answer, (kind, r) => arrayBrandOfKind(b, value, kind)(r), b.kinds.kindsOf(value), BOOLEAN);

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
    const read = getNamed(b, receiver, "constructor", ctor);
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
      b.splitKinds(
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
      ...b.anyKind(instr, ["undefined", "object", "function"], ctor, valid),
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
