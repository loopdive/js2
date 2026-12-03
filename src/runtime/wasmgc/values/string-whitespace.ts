// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr } from "../../../wasm/model/instructions.js";
import { whileLoopInstrs } from "./emit-idioms.js";
import { isWsBody } from "./string-number-grammar.js";

const get = (index: number): Instr => ({ op: "local.get", index });
const one: Instr = { op: "i32.const", value: 1 };

/** Move `cursor` by `step` over whitespace until `exhausted` holds or `charIndex` names a non-whitespace unit. */
function scanWhitespace(
  dataType: number,
  data: number,
  cursor: number,
  code: number,
  exhausted: Instr[],
  charIndex: Instr[],
  step: Instr,
): Instr[] {
  return whileLoopInstrs([
    ...exhausted,
    { op: "br_if", depth: 1 },
    get(data),
    ...charIndex,
    { op: "array.get_u", typeIdx: dataType },
    { op: "local.set", index: code },
    ...isWsBody(code),
    { op: "i32.eqz" },
    { op: "br_if", depth: 1 },
    get(cursor),
    one,
    step,
    { op: "local.set", index: cursor },
  ]);
}

/** Advance `start` past the leading whitespace of the UTF-16 range [start, end); `code` is scratch. */
export function skipLeadingWhitespace(
  dataType: number,
  data: number,
  start: number,
  end: number,
  code: number,
): Instr[] {
  return scanWhitespace(dataType, data, start, code, [get(start), get(end), { op: "i32.ge_s" }], [get(start)], {
    op: "i32.add",
  });
}

/** Narrow the UTF-16 range [start, end) in place. Offsets are absolute in the flat string's data. */
export function trimStringBounds(dataType: number, data: number, start: number, end: number, code: number): Instr[] {
  return [
    ...skipLeadingWhitespace(dataType, data, start, end, code),
    ...scanWhitespace(
      dataType,
      data,
      end,
      code,
      [get(end), get(start), { op: "i32.le_s" }],
      [get(end), one, { op: "i32.sub" }],
      {
        op: "i32.sub",
      },
    ),
  ];
}
