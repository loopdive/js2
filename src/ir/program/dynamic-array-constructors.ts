// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7352) The Array constructor on the dynamic-value legalization, beside the Error family
 * (`dynamic-error-constructors.ts`) and the wrappers (`dynamic-wrapper-constructors.ts`), and (#7579) the array
 * literal.
 *
 * `Array(…args)` and `new Array(…args)` with the callee the realm's `%Array%` (§23.1.1.1; a call and a construct
 * answer alike, NewTarget being the active function): no argument is an empty array; one number argument is
 * ArrayCreate of it, whose realm body throws the realm's RangeError for a number that is no array length; one argument
 * of any other kind, or several, is an array of them. The shared caller supplies the same arguments in a vector.
 *
 * The values of both are already evaluated (the front end, left to right), and defining them after is the same: a
 * fresh array runs no program code on a define (CreateDataProperty, never [[Set]], so no setter of Array.prototype).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { createDataElement } from "./dynamic-array-like.js";
import { forEachArgument } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  argumentCount,
  argumentOf,
  realmCall,
  type RealmConstruction,
  type RealmConstructionBuilders,
} from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst } from "./dynamic-value-types.js";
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

/** Array called through a value. Only a single argument can denote a length.
 * The other arities define own elements without invoking inherited setters. */
export function arrayCalledThroughValue(
  b: ObjectStaticBuilders,
  { instr, args, argumentVector: vector }: BuiltinCall,
  result: IrValueId,
): IrInstr[] {
  if (vector === undefined) return dynamicArrayConstruction(b, { ...instr, result }, args);
  const [count, one, single] = [b.fresh(), b.fresh(), b.fresh()];
  const first = argumentOf(b, vector, 0);
  return [
    argumentCount(vector, count),
    numberConst(1, one),
    { kind: "binary", op: "f64.eq", lhs: count, rhs: one, result: single, resultType: BOOLEAN },
    b.branch(
      single,
      (r) => [...first.instrs, ...dynamicArrayConstruction(b, { ...instr, result: r }, [first.value])],
      (r) => {
        const zero = b.fresh();
        return [
          realmCall("js.object.create-array", [count], r),
          numberConst(0, zero),
          ...forEachArgument(b, "Array argument index", vector, zero, count, (value, index) =>
            createDataElement(b, r, index, value),
          ),
        ];
      },
      result,
      CARRIER,
    ),
  ];
}

/** (#7579) The front end's array literal call (`ARRAY_LITERAL_HELPER`): its length, then key-value pairs. */
export function dynamicArrayLiteral(b: ChainBuilders, instr: Extract<IrInstr, { kind: "call" }>): IrInstr[] {
  const [length, ...pairs] = instr.args as [IrValueId, ...IrValueId[]];
  const values = pairs.filter((_, at) => at % 2 === 1);
  return arrayOf(b, length, values, (index) => [[], pairs[2 * index]!], instr.result!);
}

/** An array of `values` under the indices 0, 1, …, each key written where its value is defined. */
function arrayOfValues(b: ChainBuilders, values: readonly IrValueId[], result: IrValueId): IrInstr[] {
  const length = b.fresh();
  const constantKey: KeyOf = (index) => {
    const [text, key] = [b.fresh(), b.fresh()];
    return [[b.text(String(index), text), carried(text, key)], key];
  };
  return [numberConst(values.length, length), ...arrayOf(b, length, values, constantKey, result)];
}

/** The instructions that write the key of the value at `index`, and the key. */
type KeyOf = (index: number) => readonly [IrInstr[], IrValueId];

/**
 * ArrayCreate(`length`), then each of `values` CreateDataPropertyOrThrow under its key (§13.2.4.1 step 5, §23.1.1.1
 * step 7), into `result`.
 */
function arrayOf(
  b: ChainBuilders,
  length: IrValueId,
  values: readonly IrValueId[],
  keyOf: KeyOf,
  result: IrValueId,
): IrInstr[] {
  const word = b.fresh();
  return [
    realmCall("js.object.create-array", [length], result),
    ...(values.length > 0 ? [numberConst(FULL_DATA_DESCRIPTOR, word)] : []),
    ...values.flatMap((value, index): IrInstr[] => {
      const [instrs, key] = keyOf(index);
      return [...instrs, realmCall("js.object.define-data", [result, key, value, word])];
    }),
  ];
}
