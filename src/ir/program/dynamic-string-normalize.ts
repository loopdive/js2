// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8903) §22.1.3.15 String.prototype.normalize, for the strings whose every normalization form is known here. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorAnswer, realmCall, unlessUndefined } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, STRING, carried } from "./dynamic-value-types.js";

/**
 * Each form with the first code unit it may change a string at: below it no code point decomposes, composes with its
 * neighbour or reorders (UnicodeData.txt; é, U+00E9, is the composed form of U+0065 U+0301).
 */
const FORMS = [
  ["NFC", 0x300],
  ["NFD", 0xc0],
  ["NFKC", 0xa0],
  ["NFKD", 0xa0],
] as const;

/**
 * ToString of the receiver and of the form (absent or `undefined`, "NFC"), a RangeError for no form, then the string
 * itself where all its code units lie below the form's first change. The Unicode tables are not on this path, so any
 * other string is the run-time abort.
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
        ...b.selectorCall("js.object.string-units-below", [text], limit, unchanged),
        b.branch(
          unchanged,
          (s) => [carried(text, s)],
          (s) => b.abort(instr, "String.prototype.normalize of a string a normalization form may change", s),
          r,
          CARRIER,
        ),
      ];
    };
  const byForm = FORMS.reduceRight<Arm>(
    (otherwise, [name, limit]) =>
      (r) => {
        const [literal, literalText, asked] = [b.fresh(), b.fresh(), b.fresh()];
        return [
          b.text(name, literal),
          carried(literal, literalText),
          b.intrinsic(instr, "js.value.strict_eq", [formText, literalText], asked),
          b.branch(asked, unchangedBelow(limit), otherwise, r, CARRIER),
        ];
      },
    unknownForm,
  );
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
    ...byForm(result),
  ];
}
