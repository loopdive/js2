// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9164, #8903) §22.1.3.15 String.prototype.normalize. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorAnswer, unlessUndefined } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, STRING, carried } from "./dynamic-value-types.js";
import { byLiteral } from "./string-operands.js";

/** The forms, each at its number: 1 for one that stays decomposed, plus 2 for one of compatibility. */
export const NORMALIZATION_FORMS = ["NFC", "NFD", "NFKC", "NFKD"] as const;

/**
 * ToString of the receiver and of the form (absent or `undefined`, "NFC"), a RangeError for no form, then the string in
 * that form.
 */
export function normalize(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, args } = call;
  const [native, text, form, formText] = Array.from({ length: 4 }, b.fresh);
  const unknownForm: Arm = (r) =>
    rangeErrorAnswer(b, instr, "The normalization form should be one of NFC, NFD, NFKC, NFKD.", r);
  const forms = NORMALIZATION_FORMS.map((name, index): [string, Arm] => [
    name,
    (r) => b.selectorCall("js.object.string-normalize", [text], index, r),
  ]);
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
