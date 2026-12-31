// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { type Instr, SOURCE_POS } from "../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import { op } from "./emit.js";

export type ByteWidth = 2 | 4 | 8;

const constant = (instr: NeutralInstr | undefined, value: number) => instr?.op === "i32.const" && instr.value === value;

/**
 * readBits assembles low byte first, ORing each shifted byte into an i64.
 * The first address is already on the stack. Keep its local.tee (the byte
 * sequence may be used again), and leave the last OR to consume the accumulator.
 */
export function byteRead(body: readonly NeutralInstr[], at: number, type: number) {
  const base = body[at - 4];
  const index = body[at - 3];
  const high = body[at + 3];
  if ((base?.op !== "local.tee" && base?.op !== "local.get") || index?.op !== "local.get" || high?.op !== "i32.const")
    return;
  const width = high.value / 8 + 1;
  if (width !== 2 && width !== 4 && width !== 8) return;
  let next = at - 2;
  for (let byte = 0; byte < width; byte++) {
    if (byte) {
      const sequence = body[next++];
      const start = body[next++];
      if (
        sequence?.op !== "local.get" ||
        sequence.index !== base.index ||
        start?.op !== "local.get" ||
        start.index !== index.index
      )
        return;
    }
    if (!constant(body[next++], byte) || body[next++]?.op !== "i32.add") return;
    const read = body[next++];
    if (
      read?.op !== "sequence.get_unsigned" ||
      read.type !== type ||
      body[next++]?.op !== "i64.extend_i32_u" ||
      !constant(body[next++], 8 * byte) ||
      !constant(body[next++], high.value - 8 * byte) ||
      !constant(body[next++], 1) ||
      body[next++]?.op !== "select" ||
      body[next++]?.op !== "i64.extend_i32_u" ||
      body[next++]?.op !== "i64.shl" ||
      body[next++]?.op !== "i64.or"
    )
      return;
  }
  for (let i = at + 1; i < next - 1; i++) if (body[i]![SOURCE_POS]) return;
  return { width, lastOr: next - 1 } as const;
}

export function loadBytes(width: ByteWidth, offset: number): Instr[] {
  if (width === 8) return [{ op: "i64.load", align: 0, offset }];
  return [{ op: width === 4 ? "i32.load" : "i32.load16_u", align: 0, offset }, op("i64.extend_i32_u")];
}
