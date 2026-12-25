// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9164, #8903) §22.1.3.15 String.prototype.normalize, for the strings whose every normalization form is known here. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorAnswer, unlessUndefined } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, STRING, carried } from "./dynamic-value-types.js";
import { byLiteral } from "./string-operands.js";

/** NFC's: two strings in NFC are canonically equivalent only where they are equal. */
export const COMPOSED_BELOW = 0x300;
/**
 * Each form with the first code unit it may change a string at: below it no code point decomposes, composes with its
 * neighbour or reorders (UnicodeData.txt; é, U+00E9, is the composed form of U+0065 U+0301).
 */
const FORMS = [
  ["NFC", COMPOSED_BELOW],
  ["NFD", 0xc0],
  ["NFKC", 0xa0],
  ["NFKD", 0xa0],
] as const;

/**
 * ToString of the receiver and of the form (absent or `undefined`, "NFC"), a RangeError for no form, then the string
 * itself where the realm knows it to be in that form: all its code units lie below the form's first change or are
 * unified ideographs. The Unicode tables are not on this path, so any other string is the run-time abort.
 */
export function normalize(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, args } = call;
  const [native, text, form, formText] = Array.from({ length: 4 }, b.fresh);
  const unknownForm: Arm = (r) =>
    rangeErrorAnswer(b, instr, "The normalization form should be one of NFC, NFD, NFKC, NFKD.", r);
  const unchangedBelow =
    (limit: number): Arm =>
    (r) => {
      const unchanged = b.fresh();
      return [
        ...b.selectorCall("js.object.string-normalized-below", [text], limit, unchanged),
        b.branch(
          unchanged,
          (s) => [carried(text, s)],
          (s) => b.abort(instr, "normalize of a text the form may change: the realm has no tables", s),
          r,
          CARRIER,
        ),
      ];
    };
  const forms = FORMS.map(([name, limit]): [string, Arm] => [name, unchangedBelow(limit)]);
  return [
    ...b.stringOf(instr, receiver, native),
    carried(native, text),
    ...unlessUndefined(
      b,
      instr,
      args[0],
      { absent: (r) => [b.text("NFC", r)], present: (value) => (r) => b.stringOf(instr, value, r) },
      form,
      STRING,
    ),
    carried(form, formText),
    ...byLiteral(b, instr, formText, forms, unknownForm, CARRIER)(result),
  ];
}
