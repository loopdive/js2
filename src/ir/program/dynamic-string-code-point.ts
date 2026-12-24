// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";
import { codePointValue } from "./string-operands.js";
import { positions } from "./string-positions.js";

/** What a method answers for the index `at` of the string carrier `subject`, into its result. */
type AtIndex = (subject: IrValueId, at: IrValueId, result: IrValueId) => IrInstr[];

/**
 * ToString of the receiver, then ToIntegerOrInfinity of the first argument, from the end where it is negative and
 * `fromEnd`; `undefined` where that is no index of the string, else `answer`.
 */
function answerAtIndex(b: ObjectStaticBuilders, call: BuiltinCall, fromEnd: boolean, answer: AtIndex): Arm {
  const { instr, receiver, args } = call;
  const [text, subject, number] = [b.fresh(), b.fresh(), b.fresh()];
  const body: IrInstr[] = [
    ...b.stringOf(instr, receiver, text),
    carried(text, subject),
    ...(args[0] === undefined ? [numberConst(0, number)] : b.toNumber(instr, args[0], number)),
  ];
  const p = positions(b.fresh, body);
  const [given, length] = [p.integer(number), p.length(text)];
  const at = fromEnd ? p.select(p.below(given, p.constant(0)), p.add(length, given), given) : given;
  const isIndex = p.both(p.below(p.constant(-1), at), p.below(at, length));
  const outside: Arm = (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];
  return (result) => [...body, b.branch(isIndex, (r) => answer(subject, at, r), outside, result, CARRIER)];
}

/** (#8859) §22.1.3.4: the code point at the index (a lone surrogate is its own). */
export const codePointAt = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] =>
  answerAtIndex(b, call, false, (subject, at, r) => {
    const read: IrInstr[] = [];
    const value = positions(b.fresh, read).asNumber(codePointValue(b, read, subject, at));
    return [...read, b.intrinsic(call.instr, "js.number.box", [value], r)];
  })(result);

/** (#9144) §22.1.3.1: the code unit at the index, counted from the end where it is negative. */
export const stringAt = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] =>
  answerAtIndex(b, call, true, (subject, at, r) => {
    const end: IrInstr[] = [];
    const p = positions(b.fresh, end);
    const next = p.add(at, p.constant(1));
    return [...end, realmCall("js.object.string-substring", [subject, at, next], r)];
  })(result);
