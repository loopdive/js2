// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7914) ArraySpeciesCreate (§10.4.2.3), the array that concat, filter, map, slice and splice answer, written once
 * for all five. Where `this` is no Array (step 3), or its `constructor` is `undefined` (step 6), it is ArrayCreate.
 * The `constructor` [[Get]] itself always runs, so a getter's side effect is observed.
 *
 * A `constructor` that is an object or a function reads its @@species (step 5). The realm's %Array% answers itself
 * through its own getter: %Array% is identity-only, so no program reads or replaces that getter without the run-time
 * abort. (#7770) The realm answers these methods only in a program that never names `Symbol`
 * (`ARRAY_SPECIES_ALGORITHMS`), where no other object or function holds a @@species: only %Array% has the intrinsic
 * one, functions keep fixed intrinsic prototype chains, and ordinary object creation cannot link a function as
 * [[Prototype]] (`dynamic-object-statics.ts`, `dynamic-function-operations.ts`). Its species is `undefined`, which is
 * ArrayCreate again. Any other `constructor` is not a constructor: the TypeError (step 7).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND } from "../../runtime/contracts/native-realm-catalog.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER } from "./dynamic-value-types.js";

/** IsArray(`object`) of an object (`this` after ToObject): the realm's Array brand, into the Boolean `result`. */
export const isArrayObject = (b: ObjectStaticBuilders, object: IrValueId, result: IrValueId): IrInstr[] =>
  b.selectorCall("js.object.has-brand", [object], REALM_BRAND.array, result);

/**
 * ArraySpeciesCreate(`original`, `length`) into `result`, where `isArray` is IsArray(`original`): ArrayCreate(`length`)
 * (whose RangeError the realm throws for a length past 2^32 - 1), else the TypeError above.
 */
export function arraySpeciesCreate(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  original: IrValueId,
  isArray: IrValueId,
  length: IrValueId,
  result: IrValueId,
): IrInstr {
  const create: Arm = (r) => [realmCall("js.object.create-array", [length], r)];
  const fromConstructor: Arm = (r) => {
    const [ctor, valid] = [b.fresh(), b.fresh()];
    const read = getNamed(b, original, "constructor", ctor);
    return [
      ...read.instrs,
      read.get,
      ...b.anyKind(instr, ["undefined", "object", "function"], ctor, valid),
      b.branch(
        valid,
        create,
        (s) => typeErrorAnswer(b, instr, "object.constructor[Symbol.species] is not a constructor", s),
        r,
        CARRIER,
      ),
    ];
  };
  return b.branch(isArray, fromConstructor, create, result, CARRIER);
}
