// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The instruction spellings the linear backend's modules share.

import type { PlainInstr } from "../../wasm/model/neutral-instructions.js";
import type { Instr } from "../../wasm/model/instructions.js";
import { op, when } from "../../wasm/model/instruction-builders.js";

export { call, get, I32, I64, i32, i64, op, set, tee, when } from "../../wasm/model/instruction-builders.js";

export const readGlobal = (index: number): Instr => ({ op: "global.get", index });
export const writeGlobal = (index: number): Instr => ({ op: "global.set", index });

/** The same text for the same `content`: instructions may hold big integers. */
export const textOf = (content: unknown): string =>
  JSON.stringify(content, (_, value: unknown) => (typeof value === "bigint" ? `${value}n` : value));

/** `[condition] -> []`: traps when the condition holds. */
export const trapIf = (): Instr => when([op("unreachable")]);

/** `[condition] -> []`: leaves the `loop` around it when the condition holds. */
export const LEAVE: Instr = { op: "br_if", depth: 1 };
/** `block { loop { body; br 0 } }`: `br 1` in `body` leaves, `br 0` repeats. */
export const loop = (body: Instr[]): Instr => ({
  op: "block",
  blockType: { kind: "empty" },
  body: [{ op: "loop", blockType: { kind: "empty" }, body: [...body, { op: "br", depth: 0 }] }],
});

/** Unsigned subtraction also rules out slots below the first one, including null. */
export function slotTest(first: number, count: number): PlainInstr[] {
  return [{ op: "i32.const", value: first }, { op: "i32.sub" }, { op: "i32.const", value: count }, { op: "i32.lt_u" }];
}
