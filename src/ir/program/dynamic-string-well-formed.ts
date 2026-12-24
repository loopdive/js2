// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { INDEX, POSITION, VALUE, readSlot, slotLoop, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { CARRIER, I32, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { appendText, emptyText } from "./slot-instrs.js";
import { LEADING_SURROGATE, SUPPLEMENTARY, SURROGATE_COUNT, codePointValue, substringText } from "./string-operands.js";
import { positions } from "./string-positions.js";

const REPLACEMENT_CHARACTER = "\uFFFD";

/**
 * The receiver's ToString and a scan of its code points, `onLone` at each lone surrogate. `rest` is the slot of the
 * position after the last one, 0 where the string is well formed.
 */
function scanLoneSurrogates(
  b: ObjectStaticBuilders,
  { instr, receiver }: BuiltinCall,
  onLone: (subject: IrValueId, at: IrValueId, rest: number) => IrInstr[],
) {
  const [text, subject, start] = [b.fresh(), b.fresh(), b.fresh()];
  const rest = b.slot("after the last lone surrogate", POSITION);
  const body: IrInstr[] = [...b.stringOf(instr, receiver, text), carried(text, subject), numberConst(0, start)];
  const outer = positions(b.fresh, body);
  const length = outer.length(text);
  body.push(writeSlot(rest, outer.constant(0)));
  const before = (index: IrValueId, result: IrValueId): IrInstr[] => {
    const test: IrInstr[] = [];
    const p = positions(b.fresh, test);
    p.below(p.integer(index), length, result);
    return test;
  };
  const visit = (index: IrValueId, next: IrValueId): IrInstr[] => {
    const round: IrInstr[] = [];
    const p = positions(b.fresh, round);
    const at = p.integer(index);
    const point = codePointValue(b, round, subject, at);
    const after = p.add(at, p.constant(1));
    round.push(
      statementIf(p.inRange(point, LEADING_SURROGATE, 2 * SURROGATE_COUNT), [
        ...onLone(subject, at, rest),
        writeSlot(rest, after),
      ]),
    );
    const width = p.select(p.below(point, p.constant(SUPPLEMENTARY)), p.constant(1), p.constant(2));
    p.asNumber(p.add(at, width), next);
    return round;
  };
  body.push(...slotLoop(b, b.slot("code point", INDEX), start, before, visit));
  return { body, subject, length, rest };
}

/** (#9144) §22.1.3.10: whether the receiver's text has no lone surrogate. */
export function isWellFormed(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { body, rest } = scanLoneSurrogates(b, call, () => []);
  const after = b.fresh();
  body.push(readSlot(rest, after, I32));
  const p = positions(b.fresh, body);
  const wellFormed = p.below(after, p.constant(1));
  return [...body, b.intrinsic(call.instr, "js.boolean.box", [wellFormed], result)];
}

/** (#9144) §22.1.3.32: the receiver's text, each lone surrogate replaced. */
export function toWellFormed(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const output = b.slot("well-formed text", VALUE);
  const copyUpTo = (subject: IrValueId, end: IrValueId, rest: number): IrInstr[] => {
    const [from, part] = [b.fresh(), b.fresh()];
    return [
      readSlot(rest, from, I32),
      ...substringText(b, instr, subject, from, end, part),
      ...appendText(b, instr, output, part),
    ];
  };
  const { body, subject, length, rest } = scanLoneSurrogates(b, call, (text, at, copied) => {
    const replacement = b.fresh();
    return [
      ...copyUpTo(text, at, copied),
      b.text(REPLACEMENT_CHARACTER, replacement),
      ...appendText(b, instr, output, replacement),
    ];
  });
  return [...emptyText(b, output), ...body, ...copyUpTo(subject, length, rest), readSlot(output, result, CARRIER)];
}
