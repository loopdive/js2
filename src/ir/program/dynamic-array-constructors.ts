// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7352) The Array constructor on the dynamic-value legalization, beside the Error family
 * (`dynamic-error-constructors.ts`) and the wrappers (`dynamic-wrapper-constructors.ts`), and (#7579) the array
 * literal.
 *
 * `Array(…args)` and `new Array(…args)` with the callee the realm's `%Array%` (§23.1.1.1; a call and a construct
 * answer alike, NewTarget being the active function): no argument is an empty array; one number argument is
 * ArrayCreate of it, whose realm body throws the realm's RangeError for a number that is no array length; one argument
 * of any other kind, or several, is an array of them. Any other callee holding the constructor (through a variable)
 * reaches the dispatcher, whose built-in arm is the run-time abort.
 *
 * The values of both are already evaluated (the front end, left to right), and defining them after is the same: a
 * fresh array runs no program code on a define (CreateDataProperty, never [[Set]], so no setter of Array.prototype).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { createIndex } from "./dynamic-index-operations.js";
import { realmCall, type RealmConstruction, type RealmConstructionBuilders } from "./dynamic-realm-calls.js";
import { CARRIER, numberConst } from "./dynamic-value-types.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";

type ArrayBuilders = RealmConstructionBuilders & {
  readonly toNumber: (instr: IrInstr, value: IrValueId, result: IrValueId) => IrInstr[];
};

/** `Array(…args)` or `new Array(…args)`, into the instruction's result. */
export function dynamicArrayConstruction(
  b: ArrayBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  if (args.length !== 1) return arrayOfValues(b, args, instr.result!);
  const [value] = args as [IrValueId];
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind !== "number") return arrayOfValues(b, args, r);
    const length = b.fresh();
    return [...b.toNumber(instr, value, length), realmCall("js.object.create-array", [length], r)];
  };
  return b.kindChain(instr, value, instr.result!, arm, b.kinds.kindsOf(value), CARRIER);
}

/** (#7579) The front end's array literal call (`ARRAY_LITERAL_HELPER`): its length, then index-value pairs. */
export function dynamicArrayLiteral(instr: Extract<IrInstr, { kind: "call" }>): IrInstr[] {
  const [length, ...pairs] = instr.args as [IrValueId, ...IrValueId[]];
  return [
    realmCall("js.object.create-array", [length], instr.result!),
    ...pairs.flatMap((index, at) => (at % 2 === 0 ? [createIndex(instr.result!, index, pairs[at + 1]!)] : [])),
  ];
}

/** ArrayCreate, then each of `values` created at its index (§23.1.1.1 step 7), into `result`. */
export function arrayOfValues(
  b: Pick<ChainBuilders, "fresh">,
  values: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const length = b.fresh();
  return [
    numberConst(values.length, length),
    realmCall("js.object.create-array", [length], result),
    ...values.flatMap((value, position) => {
      const index = b.fresh();
      return [numberConst(position, index), createIndex(result, index, value)];
    }),
  ];
}
