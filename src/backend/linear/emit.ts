// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The instruction spellings the linear backend's modules share.

import type { Instr, ValType } from "../../wasm/model/instructions.js";

export const I32: ValType = { kind: "i32" };
export const I64: ValType = { kind: "i64" };

export const i32 = (value: number): Instr => ({ op: "i32.const", value: value | 0 });
export const i64 = (value: bigint): Instr => ({ op: "i64.const", value: BigInt.asIntN(64, value) });
export const get = (index: number): Instr => ({ op: "local.get", index });
export const set = (index: number): Instr => ({ op: "local.set", index });
export const tee = (index: number): Instr => ({ op: "local.tee", index });
export const call = (funcIdx: number): Instr => ({ op: "call", funcIdx });
/** An instruction without immediates. */
type BareOp = { [K in Instr["op"]]: { op: K } extends Extract<Instr, { op: K }> ? K : never }[Instr["op"]];
export const op = (name: BareOp): Instr => ({ op: name }) as Instr;

export const when = (then: Instr[], otherwise?: Instr[], type?: ValType): Instr => ({
  op: "if",
  blockType: type ? { kind: "val", type } : { kind: "empty" },
  then,
  ...(otherwise && { else: otherwise }),
});
/** `[condition] -> []`: traps when the condition holds. */
export const trapIf = (): Instr => when([op("unreachable")]);

/** `block { loop { body; br 0 } }`: `br 1` in `body` leaves, `br 0` repeats. */
export const loop = (body: Instr[]): Instr => ({
  op: "block",
  blockType: { kind: "empty" },
  body: [{ op: "loop", blockType: { kind: "empty" }, body: [...body, { op: "br", depth: 0 }] }],
});
