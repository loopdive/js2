// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr } from "../../../wasm/model/instructions.js";
import { counterLoopInstrs, whileLoopInstrs } from "./emit-idioms.js";
import { isWsBody } from "./string-number-grammar.js";

const get = (index: number): Instr => ({ op: "local.get", index });
const one: Instr = { op: "i32.const", value: 1 };

/** `code = data[index]`, then leave the loop (`br_if 1`) unless it is whitespace. */
function breakUnlessWhitespace(dataType: number, data: number, index: Instr[], code: number): Instr[] {
  return [
    get(data),
    ...index,
    { op: "array.get_u", typeIdx: dataType },
    { op: "local.set", index: code },
    ...isWsBody(code),
    { op: "i32.eqz" },
    { op: "br_if", depth: 1 },
  ];
}

/** Advance `start` past the leading whitespace of the UTF-16 range [start, end); `code` is scratch. */
export function skipLeadingWhitespace(
  dataType: number,
  data: number,
  start: number,
  end: number,
  code: number,
): Instr[] {
  return counterLoopInstrs({
    i: start,
    bound: [get(end)],
    body: breakUnlessWhitespace(dataType, data, [get(start)], code),
  });
}

/** Move `end` back before the trailing whitespace of the UTF-16 range [start, end); `code` is scratch. */
export function skipTrailingWhitespace(
  dataType: number,
  data: number,
  start: number,
  end: number,
  code: number,
): Instr[] {
  return whileLoopInstrs([
    get(end),
    get(start),
    { op: "i32.le_s" },
    { op: "br_if", depth: 1 },
    ...breakUnlessWhitespace(dataType, data, [get(end), one, { op: "i32.sub" }], code),
    get(end),
    one,
    { op: "i32.sub" },
    { op: "local.set", index: end },
  ]);
}

/** Narrow the UTF-16 range [start, end) in place. Offsets are absolute in the flat string's data. */
export function trimStringBounds(dataType: number, data: number, start: number, end: number, code: number): Instr[] {
  return [
    ...skipLeadingWhitespace(dataType, data, start, end, code),
    ...skipTrailingWhitespace(dataType, data, start, end, code),
  ];
}
