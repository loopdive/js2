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

/** The string carrier a scan runs over, and the slot of the position after the last lone surrogate, 0 before the first. */
interface Scan {
  readonly subject: IrValueId;
  readonly rest: number;
}

/** The receiver's ToString and a scan of its code points, `onLone` at each lone surrogate, appended to `body`. */
function scanLoneSurrogates(
  b: ObjectStaticBuilders,
  { instr, receiver }: BuiltinCall,
  body: IrInstr[],
  onLone: (scan: Scan, at: IrValueId) => IrInstr[],
): Scan & { readonly length: IrValueId } {
  const [text, subject, start] = [b.fresh(), b.fresh(), b.fresh()];
  const scan: Scan = { subject, rest: b.slot("after the last lone surrogate", POSITION) };
  body.push(...b.stringOf(instr, receiver, text), carried(text, subject), numberConst(0, start));
  const outer = positions(b.fresh, body);
  const length = outer.length(text);
  body.push(writeSlot(scan.rest, outer.constant(0)));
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
        ...onLone(scan, at),
        writeSlot(scan.rest, after),
      ]),
    );
    const width = p.select(p.below(point, p.constant(SUPPLEMENTARY)), p.constant(1), p.constant(2));
    p.asNumber(p.add(at, width), next);
    return round;
  };
  body.push(...slotLoop(b, b.slot("code point", INDEX), start, before, visit));
  return { ...scan, length };
}

/** (#9144) §22.1.3.10: whether the receiver's text has no lone surrogate. */
export function isWellFormed(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const body: IrInstr[] = [];
  const { rest } = scanLoneSurrogates(b, call, body, () => []);
  const after = b.fresh();
  body.push(readSlot(rest, after, I32));
  const p = positions(b.fresh, body);
  const wellFormed = p.below(after, p.constant(1));
  return [...body, b.intrinsic(call.instr, "js.boolean.box", [wellFormed], result)];
}

/** (#9144) §22.1.3.31: the receiver's text, each lone surrogate replaced. */
export function toWellFormed(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const output = b.slot("well-formed text", VALUE);
  const copyUpTo = ({ subject, rest }: Scan, end: IrValueId): IrInstr[] => {
    const [from, part] = [b.fresh(), b.fresh()];
    return [
      readSlot(rest, from, I32),
      ...substringText(b, instr, subject, from, end, part),
      ...appendText(b, instr, output, part),
    ];
  };
  const body: IrInstr[] = emptyText(b, output);
  const scanned = scanLoneSurrogates(b, call, body, (scan, at) => {
    const replacement = b.fresh();
    return [
      ...copyUpTo(scan, at),
      b.text(REPLACEMENT_CHARACTER, replacement),
      ...appendText(b, instr, output, replacement),
    ];
  });
  return [...body, ...copyUpTo(scanned, scanned.length), readSlot(output, result, CARRIER)];
}
