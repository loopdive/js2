// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr } from "../../../wasm/model/instructions.js";
import { isWsBody } from "./string-number-grammar.js";

/** Narrow the UTF-16 range [start, end) in place. Offsets are absolute in the flat string's data. */
export function trimStringBounds(dataType: number, data: number, start: number, end: number, code: number): Instr[] {
  const get = (index: number): Instr => ({ op: "local.get", index });
  const one: Instr = { op: "i32.const", value: 1 };
  function scan(cursor: number, exhausted: Instr[], charIndex: Instr[], step: Instr): Instr {
    return {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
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
            { op: "br", depth: 0 },
          ],
        },
      ],
    };
  }
  return [
    scan(start, [get(start), get(end), { op: "i32.ge_s" }], [get(start)], { op: "i32.add" }),
    scan(end, [get(end), get(start), { op: "i32.le_s" }], [get(end), one, { op: "i32.sub" }], { op: "i32.sub" }),
  ];
}
