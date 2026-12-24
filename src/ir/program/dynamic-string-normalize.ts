// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { INDEX, readSlot, slotLoop, successor } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorAnswer, unlessUndefined } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, STRING, carried, numberConst } from "./dynamic-value-types.js";
import { codeUnitAt } from "./string-operands.js";
import { positions } from "./string-positions.js";

/** Each normalization form with the first code unit that it may change (UAX #15), alone or beside another. */
const FORMS = [
  ["NFC", 0x300],
  ["NFD", 0xc0],
  ["NFKC", 0xa0],
  ["NFKD", 0xa0],
] as const;

/**
 * (#9164) §22.1.3.15: the receiver's ToString, then the form's, a RangeError for one that is none. The answer is the text
 * itself where the form changes none of its code units. The realm has no Unicode tables, so any other text aborts.
 */
export function normalize(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, args } = call;
  const [text, subject, form, formText] = Array.from({ length: 4 }, b.fresh);
  const body: IrInstr[] = [
    ...b.stringOf(instr, receiver, text),
    carried(text, subject),
    ...unlessUndefined(
      b,
      instr,
      args[0],
      { absent: (r) => [b.text("NFC", r)], present: (value) => (r) => b.stringOf(instr, value, r) },
      formText,
      STRING,
    ),
    carried(formText, form),
  ];
  const p = positions(b.fresh, body);
  const unknown = p.constant(0);
  const firstChanged = FORMS.reduceRight((otherwise, [name, unit]) => {
    const [literal, named, is] = [b.fresh(), b.fresh(), b.fresh()];
    body.push(
      b.text(name, literal),
      carried(literal, named),
      b.intrinsic(instr, "js.value.strict_eq", [form, named], is),
    );
    return p.select(is, p.constant(unit), otherwise);
  }, unknown);
  const noForm: Arm = (r) =>
    rangeErrorAnswer(b, instr, "The normalization form should be one of NFC, NFD, NFKC, NFKD.", r);
  body.push(
    b.branch(p.below(unknown, firstChanged), unchanged(b, instr, subject, text, firstChanged), noForm, result, CARRIER),
  );
  return body;
}

/** The string carrier `subject` (`text`) where each of its code units is below `firstChanged`, else the abort. */
const unchanged =
  (b: ObjectStaticBuilders, instr: IrInstr, subject: IrValueId, text: IrValueId, firstChanged: IrValueId): Arm =>
  (result) => {
    const [start, reached, isChanged] = [b.fresh(), b.fresh(), b.fresh()];
    const slot = b.slot("code unit", INDEX);
    const scan: IrInstr[] = [numberConst(0, start)];
    const length = positions(b.fresh, scan).length(text);
    const isUnchanged = (index: IrValueId, answer: IrValueId): IrInstr[] => {
      const test: IrInstr[] = [];
      const p = positions(b.fresh, test);
      const at = p.integer(index);
      p.both(p.below(at, length), p.below(codeUnitAt(b, test, subject, at), firstChanged), answer);
      return test;
    };
    scan.push(
      ...slotLoop(b, slot, start, isUnchanged, (index, next) => successor(b, index, next)),
      readSlot(slot, reached),
    );
    const p = positions(b.fresh, scan);
    p.below(p.integer(reached), length, isChanged);
    const needsTables: Arm = (r) =>
      b.abort(instr, "normalize of a text the form may change: the realm has no tables", r);
    return [...scan, b.branch(isChanged, needsTables, (r) => [carried(text, r)], result, CARRIER)];
  };
