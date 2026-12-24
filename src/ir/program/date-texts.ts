// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8903) Date.prototype's `toUTCString`, `toDateString` and `toTimeString`: parts of the text `toString` answers. */
import { DATE_TEXT_METHODS, DATE_TEXT_ZONE, type DateTextMethod } from "../../shared/contracts/date-components.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, booleanOf, carried } from "./dynamic-value-types.js";
import { substringText } from "./string-operands.js";
import { positions } from "./string-positions.js";

export const isDateTextMethod = (name: string): name is DateTextMethod =>
  (DATE_TEXT_METHODS as readonly string[]).includes(name);

/** A text of its own, or `[start, end)` of `Www Mmm DD YYYY HH:mm:ss GMT+0000 (Coordinated Universal Time)`. */
type Part = string | readonly [start: number, end: number];
const TIME = `HH:mm:ss${DATE_TEXT_ZONE}`.length;
/** The year has four to six digits and may have a sign, so a negative start and an end up to 0 count from the end. */
const PARTS: Readonly<Record<DateTextMethod, readonly Part[]>> = {
  toDateString: [[0, -TIME - 1]],
  toTimeString: [[-TIME, 0]],
  toUTCString: [[0, 3], ", ", [8, 11], [4, 8], [11, " GMT".length - DATE_TEXT_ZONE.length]],
};

/** The text of the time value `time` that `name` answers; an invalid one's is "Invalid Date" for each. */
export function dateText(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  time: IrValueId,
  name: DateTextMethod,
  result: IrValueId,
): IrInstr[] {
  const [whole, valid] = [b.fresh(), b.fresh()];
  const parts: Arm = (r) => {
    const native = b.fresh();
    const body: IrInstr[] = [b.intrinsic(instr, "js.value.as_string", [whole], native)];
    const p = positions(b.fresh, body);
    const length = p.length(native);
    const position = (at: number, fromEnd: boolean) => (fromEnd ? p.add(length, p.constant(at)) : p.constant(at));
    const texts = PARTS[name].map((part) => {
      const text = b.fresh();
      if (typeof part === "string") body.push(b.text(part, text));
      else {
        const [start, end] = part;
        body.push(...substringText(b, instr, whole, position(start, start < 0), position(end, end <= 0), text));
      }
      return text;
    });
    const joined = texts.reduce((left, right) => {
      const both = b.fresh();
      body.push(b.concat(left, right, both));
      return both;
    });
    return [...body, carried(joined, r)];
  };
  return [
    realmCall("js.object.date-to-string", [time], whole),
    booleanOf("f64.eq", time, time, valid),
    b.branch(valid, parts, (r) => [carried(whole, r)], result, CARRIER),
  ];
}
