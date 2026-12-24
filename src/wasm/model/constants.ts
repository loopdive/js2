// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr, ValType } from "./instructions.js";

/** A value in the carrier of its type: a bigint is an i64, any other a number. */
export interface Constant {
  readonly type: ValType;
  readonly value: number | bigint;
}

/** The instruction that pushes a constant. */
export function constant({ type, value }: Constant): Instr {
  if (typeof value === "bigint") return { op: "i64.const", value };
  return { op: type.kind === "f64" || type.kind === "f32" ? `${type.kind}.const` : "i32.const", value };
}
