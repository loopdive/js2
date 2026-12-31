// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Short names for the instructions that code generators write most.

import type { Instr, ValType } from "./instructions.js";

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

function copyOf(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(copyOf);
  if (value instanceof Uint8Array) return value.slice();
  const copy: Record<string, unknown> = { ...value };
  for (const key in copy) copy[key] = copyOf(copy[key]);
  return copy;
}

/** Instructions of their own for one more place of the same code. `structuredClone` takes several times as long. */
export const copied = <T>(instructions: readonly T[]): T[] => instructions.map(copyOf) as T[];
