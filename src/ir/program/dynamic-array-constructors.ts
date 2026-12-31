// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7352) The Array constructor on the dynamic-value legalization, beside the Error family
 * (`dynamic-error-constructors.ts`) and the wrappers (`dynamic-wrapper-constructors.ts`), and (#7579) the array
 * literal.
 *
 * `Array(…args)` and `new Array(…args)` with the callee the realm's `%Array%` (§23.1.1.1; a call and a construct
 * answer alike, NewTarget being the active function): no argument is an empty array; one number argument is
 * ArrayCreate of it, whose realm body throws the realm's RangeError for a number that is no array length; one argument
 * of any other kind, or several, is an array of them. A call through a value has them in the caller's vector
 * ({@link arrayOfArguments}).
 *
 * The values of both are already evaluated (the front end, left to right), and defining them after is the same: a
 * fresh array runs no program code on a define (CreateDataProperty, never [[Set]], so no setter of Array.prototype).
 */
import { ARRAY_LITERALS } from "../../shared/contracts/array-literals.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { createIndex } from "./dynamic-index-operations.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { emptyArray, setLength, unlessAppendedAtOnce } from "./dynamic-array-like.js";
import { INDEX, callArguments, readSlot, successor, writeSlot } from "./dynamic-index-loop.js";
import { sharedCall } from "./shared-function-family.js";
import { APPEND_ITERATED_HELPER } from "./to-primitive-variants.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { type AtOnce, forEachIterated } from "./dynamic-iterated-values.js";
import { namedKey, realmCall, type RealmConstruction, type RealmConstructionBuilders } from "./dynamic-realm-calls.js";
import { CARRIER, F64, numberConst, sum } from "./dynamic-value-types.js";
import { objectKinds, type CarrierKind } from "./dynamic-value-kinds.js";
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
  return b.answeringProxies.kindChain(instr, value, instr.result!, arm, b.kinds.kindsOf(value), CARRIER);
}

/** (#8663) `Array(…)` of a call's two or more arguments, which the realm's built-in caller may hold in its vector. */
export function arrayOfArguments(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const count = b.fresh();
  const list = callArguments(b, "Array argument index", call, count);
  return [list.count, ...emptyArray(b, result), ...list.each((value, index) => [createIndex(result, index, value)])];
}

/** Literal operands are length, then index-value pairs. Even a trailing hole changes the required length. */
export function denseLiteralValues(
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  { args }: LiteralCall,
): IrValueId[] | undefined {
  const count = (args.length - 1) / 2;
  const matches = (at: number, expected: number) => {
    const d = definitions.get(args[at]!);
    return d?.kind === "const" && d.value.kind === "f64" && d.value.value === expected;
  };
  if (count < 1 || count > ARRAY_LITERALS.length || !Number.isInteger(count) || !matches(0, count)) return;
  const values: IrValueId[] = [];
  for (let i = 0; i < count; i++) {
    if (!matches(2 * i + 1, i)) return;
    values.push(args[2 * i + 2]!);
  }
  return values;
}

export function dynamicArrayLiteral(instr: LiteralCall, definitions: ReadonlyMap<IrValueId, IrInstr>): IrInstr[] {
  const values = denseLiteralValues(definitions, instr);
  if (values) return [realmCall(ARRAY_LITERALS[values.length - 1]!, values, instr.result!)];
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

type LiteralCall = Extract<IrInstr, { kind: "call" }>;

/** ArrayAccumulation on a fresh array. Define data properties without invoking inherited setters. */
function append(
  b: ObjectStaticBuilders,
  array: IrValueId,
  index: IrValueId,
  value: IrValueId,
  next: IrValueId,
): IrInstr[] {
  return [createIndex(array, index, value), ...successor(b, index, next)];
}

export function appendArrayElement(b: ObjectStaticBuilders, instr: LiteralCall): IrInstr[] {
  const [array, index, value] = instr.args as [IrValueId, IrValueId, IrValueId?];
  if (value !== undefined) return append(b, array, index, value, instr.result!);
  const length = namedKey(b, "length");
  return [
    ...successor(b, index, instr.result!),
    ...length.instrs,
    ...setLength(b, instr, "array literal", array, length.key, instr.result!),
  ];
}

/**
 * `ARRAY_SPREAD_HELPER(array, index, iterable)`: a program's spreads share the iteration, but for a known primitive,
 * whose own is smaller than the one of every kind.
 */
export const spreadArrayElements = (b: ObjectStaticBuilders, instr: LiteralCall): IrInstr[] =>
  b.program.sharedToPrimitive && objectKinds(b.kinds.kindsOf(instr.args[2]!)).length > 0
    ? [sharedCall(instr, APPEND_ITERATED_HELPER, instr.args, instr.result!, F64)]
    : appendIterated(b, instr);

export function appendIterated(b: ObjectStaticBuilders, instr: LiteralCall): IrInstr[] {
  const [array, index, iterable] = instr.args as [IrValueId, IrValueId, IrValueId];
  const slot = b.slot("array spread index", INDEX);
  const step = (value: IrValueId): IrInstr[] => {
    const [current, next] = [b.fresh(), b.fresh()];
    return [readSlot(slot, current), ...append(b, array, current, value, next), writeSlot(slot, next)];
  };
  const atOnce: AtOnce = (source, end, steps) => {
    const [from, next] = [b.fresh(), b.fresh()];
    return [
      numberConst(0, from),
      ...unlessAppendedAtOnce(b, { source, from, to: end, target: array, at: index }, steps, [
        sum(index, end, next),
        writeSlot(slot, next),
      ]),
    ];
  };
  return [
    writeSlot(slot, index),
    ...forEachIterated(b, instr, iterable, "array spread", step, atOnce),
    readSlot(slot, instr.result!),
  ];
}
