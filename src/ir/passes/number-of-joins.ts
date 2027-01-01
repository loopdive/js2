// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * ToNumber of a value that is a number or undefined, as the element is that a loop hands to a copied function:
 *
 *     v = c ? undefined : box(x);  is_number(v) ? unbox(v) : convert(v)   →   c ? convert(undefined) : x
 *
 * The conversion then stands in an arm that is rarely taken, so a loop gets its copy for the usual turns.
 */
import { forEachBodyInstruction, intrinsicInput } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrIf, IrInstrIntrinsic, IrValueId } from "../core/nodes.js";
import { renameDirectOperands } from "./inline-small.js";
import { rewriteBlocks } from "./rewriting.js";

/** Undefined where `cond` holds, or where it does not, and otherwise the boxed `number`. */
interface NumberOrUndefined {
  readonly cond: IrValueId;
  readonly rare: "then" | "else";
  readonly none: IrInstrIntrinsic;
  readonly number: IrValueId;
}

export function numberOfJoins(fn: IrFunction): IrFunction {
  const joins = new Map<IrValueId, NumberOrUndefined>();
  const tested = new Map<IrValueId, IrValueId>();
  forEachBodyInstruction(fn, (instr) => {
    const join = instr.kind === "if" ? joinOf(instr) : undefined;
    if (join) joins.set(instr.result!, join);
    const value = intrinsicInput(instr, "js.value.is_number");
    if (value !== undefined) tested.set(instr.result!, value);
  });
  if (joins.size === 0 || tested.size === 0) return fn;
  let { valueCount } = fn;
  const blocks = rewriteBlocks(fn, (instr, out) => {
    const value = instr.kind === "if" ? tested.get(instr.cond) : undefined;
    const join = value === undefined ? undefined : joins.get(value);
    if (!join || !isConversionOf(value!, instr as IrInstrIf)) return void out.push(instr);
    const { elseValue: converted, else: conversion, ...rest } = instr as IrInstrIf;
    const { cond, rare, number } = join;
    const none = { ...join.none, result: valueCount++ as IrValueId };
    const convert = [none, renameDirectOperands(conversion[0]!, new Map([[value!, none.result]]))];
    out.push(
      rare === "then"
        ? { ...rest, cond, rare, then: convert, thenValue: converted, else: [], elseValue: number }
        : { ...rest, cond, rare, then: [], thenValue: number, else: convert, elseValue: converted },
    );
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks, valueCount };
}

/** Each arm makes nothing but its value, so the number is one from outside of the `if`. */
function joinOf({ cond, then, thenValue, else: otherwise, elseValue }: IrInstrIf): NumberOrUndefined | undefined {
  if (then.length !== 1 || otherwise.length !== 1) return undefined;
  const [first, second] = [then[0]!, otherwise[0]!];
  if (first.result !== thenValue || second.result !== elseValue) return undefined;
  const rare = isUndefined(first) ? "then" : "else";
  const [none, boxed] = rare === "then" ? [first, second] : [second, first];
  const number = intrinsicInput(boxed, "js.number.box");
  return number === undefined || !isUndefined(none) ? undefined : { cond, rare, none, number };
}

const isUndefined = (instr: IrInstr): instr is IrInstrIntrinsic =>
  instr.kind === "intrinsic" && instr.id === "js.value.undefined";

/** Whether the arms of an `if` that asks whether `value` is a number unbox it and call its conversion. */
function isConversionOf(value: IrValueId, { then, thenValue, else: otherwise, elseValue }: IrInstrIf): boolean {
  if (then.length !== 1 || otherwise.length !== 1) return false;
  const [unboxed, converted] = [then[0]!, otherwise[0]!];
  const isUnboxed = intrinsicInput(unboxed, "js.number.unbox") === value && unboxed.result === thenValue;
  return isUnboxed && converted.kind === "call" && converted.result === elseValue;
}
