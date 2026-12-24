// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { NATIVE_STRING_MAX_LENGTH } from "../core/string-runtime.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorAnswer, realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, STRING, carried } from "./dynamic-value-types.js";
import { substringText } from "./string-operands.js";
import { positions } from "./string-positions.js";

/**
 * §22.1.3.17.1 StringPaddingBuiltinsImpl of padStart or padEnd, by the end `at` that is padded: the receiver's
 * ToString, ToLength(maxLength), and only where that is past the string's end the filler's ToString. A result past the
 * native string limit is the RangeError an engine throws past its own.
 */
export function pad(b: ObjectStaticBuilders, call: BuiltinCall, at: "start" | "end", result: IrValueId): IrInstr[] {
  const { instr, receiver, args } = call;
  const [text, maxLength, filler] = [b.fresh(), b.fresh(), b.fresh()];
  const body: IrInstr[] = [...b.stringOf(instr, receiver, text)];
  const outer = positions(b.fresh, body);
  const length = outer.length(text);
  if (args[0] === undefined) return [...body, carried(text, result)];
  body.push(...b.toNumber(instr, args[0], maxLength));
  const wanted = outer.integer(maxLength);
  const unpadded: Arm = (r) => [carried(text, r)];

  /** §22.1.3.17.2 StringPad: the filler repeated and cut to the missing units. */
  const padded: Arm = (r) => {
    const [units, whole, repeated, rest, padding, joined] = Array.from({ length: 6 }, b.fresh);
    const arm: IrInstr[] = [carried(filler, units)];
    const p = positions(b.fresh, arm);
    const fillerLength = p.length(filler);
    const missing = p.sub(wanted, length);
    const count = p.quotient(missing, fillerLength);
    const remainder = p.sub(missing, p.times(count, fillerLength));
    arm.push(
      realmCall("js.object.string-repeat", [units, count], repeated),
      b.intrinsic(instr, "js.value.as_string", [repeated], whole),
      ...substringText(b, instr, units, p.constant(0), remainder, rest),
      b.concat(whole, rest, padding),
      at === "start" ? b.concat(padding, text, joined) : b.concat(text, padding, joined),
      carried(joined, r),
    );
    return arm;
  };
  const withFiller: Arm = (r) => {
    const arm: IrInstr[] = [...fillerText(b, call, filler)];
    const p = positions(b.fresh, arm);
    const isEmpty = p.below(p.length(filler), p.constant(1));
    const tooLong = p.below(p.constant(NATIVE_STRING_MAX_LENGTH), wanted);
    const checked: Arm = (answer) => [
      b.branch(tooLong, (e) => rangeErrorAnswer(b, instr, "Invalid string length", e), padded, answer, CARRIER),
    ];
    arm.push(b.branch(isEmpty, unpadded, checked, r, CARRIER));
    return arm;
  };
  body.push(b.branch(outer.below(length, wanted), withFiller, unpadded, result, CARRIER));
  return body;
}

/** The filler, a space where the call passes none or `undefined`. */
function fillerText(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const space: Arm = (r) => [b.text(" ", r)];
  if (args[1] === undefined) return space(result);
  const absent = b.holds(instr, args[1], ["undefined"]);
  return [...absent.instrs, b.branch(absent.cond, space, (r) => b.stringOf(instr, args[1]!, r), result, STRING)];
}
