// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Turn the checked copy of an append loop into a single flat string. */
import type { IrLoop } from "../analysis/slot-ssa.js";
import type { StringFill } from "../analysis/string-fill.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { writeSlot } from "../core/statements.js";
import { realmCall } from "../program/dynamic-realm-calls.js";
import type { NewValues } from "./new-values.js";

export function fillString(
  { slot, counter, units }: StringFill,
  loop: IrLoop,
  bound: IrValueId,
  values: NewValues,
  run: (loop: IrInstr) => readonly IrInstr[],
) {
  const body: IrInstr[] = [];
  const width = values.constantNumber(units.size, loop, body);
  const turns = values.number({ kind: "unary", op: "f64.ceil", rand: bound }, loop, body);
  const length = values.number({ kind: "binary", op: "f64.mul", lhs: turns, rhs: width }, loop, body);
  const buffer = values.next();
  body.push(realmCall("js.object.string-buffer", [length], buffer));
  const turn: IrInstr[] = [];
  const base = values.number({ kind: "binary", op: "f64.mul", lhs: counter, rhs: width }, loop, turn);
  // Only replace the writes. The normal dead code pass retires the unused
  // concatenations and substrings together with their allocation sites.
  let offset = 0;
  for (const i of loop.body) {
    const unit = units.get(i);
    if (unit === undefined) {
      turn.push(i);
      continue;
    }
    const rhs = values.constantNumber(offset++, i, turn);
    const at = values.number({ kind: "binary", op: "f64.add", lhs: base, rhs }, i, turn);
    let code: IrValueId;
    if (typeof unit === "number") code = values.constantNumber(unit, i, turn);
    else {
      const rand = values.next();
      turn.push(realmCall("js.object.flat-string-unit", [unit.text, unit.at], rand));
      code = values.number({ kind: "unary", op: "f64.convert_i32_s", rand }, i, turn);
    }
    turn.push(realmCall("js.object.string-buffer-put", [buffer, at, code]));
  }
  body.push(...run({ ...loop, body: turn }), writeSlot(slot, buffer));
  return body;
}
