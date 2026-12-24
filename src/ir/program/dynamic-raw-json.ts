// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8360) JSON.rawJSON in the dynamic-value legalization: a frozen object that holds the text of one JSON primitive,
 * which JSON.stringify writes as it is (`dynamic-json-stringify.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { operand, realmCall, syntaxErrorAnswer } from "./dynamic-realm-calls.js";
import { CARRIER, booleanOf, carried } from "./dynamic-value-types.js";
import { codeUnitAt } from "./string-operands.js";
import { positions } from "./string-positions.js";

/** The code units a raw text neither starts nor ends with: tab, line feed, carriage return and space. */
const JSON_WHITESPACE = [0x09, 0x0a, 0x0d, 0x20];
/** `[` and `{`: a text that starts so is an array's or an object's, or no JSON at all. */
const OPENING_BRACKETS = [0x5b, 0x7b];

/** Whether JSON.rawJSON refuses `text` (`string` as a carrier) by its first or last code unit, appended to `body`. */
function refusedByItsEnds(b: ObjectStaticBuilders, text: IrValueId, string: IrValueId, body: IrInstr[]): IrValueId {
  const p = positions(b.fresh, body);
  const isOneOf = (at: IrValueId, units: readonly number[]): IrValueId[] => {
    const unit = codeUnitAt(b, body, string, at);
    return units.map((each) => p.inRange(unit, each, 1));
  };
  return [
    ...isOneOf(p.constant(0), [...JSON_WHITESPACE, ...OPENING_BRACKETS]),
    ...isOneOf(p.sub(p.length(text), p.constant(1)), JSON_WHITESPACE),
  ].reduce((some, each) => {
    const either = b.fresh();
    body.push(booleanOf("i32.or", some, each, either));
    return either;
  });
}

/** JSON.rawJSON(text). The empty string has no code unit to refuse: the parser throws its SyntaxError. */
export function rawJson(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const value = operand(b, instr, args[0]);
  const [text, string, parsed, reviver] = Array.from({ length: 4 }, b.fresh) as [
    IrValueId,
    IrValueId,
    IrValueId,
    IrValueId,
  ];
  const instrs: IrInstr[] = [...value.instrs, ...b.stringOf(instr, value.value, text), carried(text, string)];
  const refused = refusedByItsEnds(b, text, string, instrs);
  return [
    ...instrs,
    b.branch(
      refused,
      (r) => syntaxErrorAnswer(b, instr, "Invalid value for JSON.rawJSON", r),
      (r) => [
        { kind: "const", value: { kind: "null", ty: CARRIER }, result: reviver, resultType: CARRIER },
        realmCall("js.object.json-parse", [string, reviver], parsed),
        realmCall("js.object.create-raw-json", [string], r),
      ],
      result,
      CARRIER,
    ),
  ];
}
