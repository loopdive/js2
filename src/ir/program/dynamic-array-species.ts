// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7914) ArraySpeciesCreate (§10.4.2.3), the array that concat, filter, map, slice and splice answer, written once
 * for all five. Where `this` is no Array (step 3), or its `constructor` is `undefined` (step 6), it is ArrayCreate.
 * The `constructor` [[Get]] itself always runs, so a getter's side effect is observed.
 *
 * A `constructor` that is an object or a function reads its @@species (step 5). The realm answers it where no program
 * value can have given that constructor a @@species of its own: the realm answers these methods only in a program
 * that never names `Symbol` (`ARRAY_SPECIES_ALGORITHMS`), functions keep fixed intrinsic prototype chains, and
 * ordinary creation cannot link a function as [[Prototype]] (`dynamic-object-statics.ts`,
 * `dynamic-function-operations.ts`). So:
 * - %Array%'s @@species is its own getter, answering %Array% (%Array% is identity-only: no program reads or replaces
 *   it without the run-time abort): ArrayCreate;
 * - a source function or an object has no @@species: ArrayCreate;
 * - any other function is one the realm made (a built-in, which may have a @@species of its own, as %RegExp% has):
 *   the named abort, never a silent realm Array;
 * - any other value is not a constructor: the TypeError (step 7).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { intrinsicId } from "../../runtime/contracts/native-realm-catalog.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";

const BUILTIN_CONSTRUCTOR = "ArraySpeciesCreate with a built-in constructor other than %Array%";

/**
 * ArraySpeciesCreate(`original`, `length`) into `result`, where `isArray` is IsArray(`original`): ArrayCreate(`length`)
 * (whose RangeError the realm throws for a length past 2^32 - 1), else the abort or the TypeError above.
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
  const builtin: Arm = (r) => b.abort(instr, BUILTIN_CONSTRUCTOR, r);
  const fromFunction =
    (ctor: IrValueId): Arm =>
    (r) => {
      // Without source functions every function value is a built-in.
      const source: Arm = b.program.objects.functions
        ? (s) => {
            const layout = b.fresh();
            return [
              realmCall("js.object.has-source-closure-layout", [ctor], layout),
              b.branch(layout, create, builtin, s, CARRIER),
            ];
          }
        : builtin;
      const realmArray = identityTest(b, instr, intrinsicId("Array"), ctor, create);
      return [...realmArray.instrs, b.branch(realmArray.cond, realmArray.answer, source, r, CARRIER)];
    };
  const fromConstructor: Arm = (r) => {
    const ctor = b.fresh();
    const read = getNamed(b, original, "constructor", ctor);
    const arm = (kind: CarrierKind, s: IrValueId): IrInstr[] => {
      if (kind === "function") return fromFunction(ctor)(s);
      if (kind === "undefined" || IS_OBJECT[kind]) return create(s);
      return typeErrorAnswer(b, instr, "object.constructor[Symbol.species] is not a constructor", s);
    };
    return [...read.instrs, read.get, ...b.kindChain(instr, ctor, r, arm, b.kinds.kindsOf(ctor), CARRIER)];
  };
  return b.branch(isArray, fromConstructor, create, result, CARRIER);
}
