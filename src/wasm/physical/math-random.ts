// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The host-free `Math.random` generator (§21.3.2.27 leaves the algorithm implementation-defined), shared by legacy
 * allocation and the Prepared realm: xorshift64 over one mutable i64 global, whose top 53 bits scale into [0, 1).
 * This is not a cryptographic generator; callers needing entropy must use an explicit platform capability.
 */
import type { Instr } from "../model/instructions.js";

/** How the name of the state's global ends: a module for a host with an entropy source seeds it at its start. */
export const MATH_RANDOM_STATE = ":math-random:state";
/** The state's initial value: any non-zero constant, since a standalone module has no entropy source. */
export const MATH_RANDOM_SEED = 0x123456789abcdefn;

/** One step of the generator whose state is the i64 global `stateIndex`; the body needs no locals. */
export function buildMathRandomBody(stateIndex: number): Instr[] {
  const mix = (shift: bigint, op: "i64.shl" | "i64.shr_u"): Instr[] => [
    { op: "global.get", index: stateIndex },
    { op: "global.get", index: stateIndex },
    { op: "i64.const", value: shift },
    { op },
    { op: "i64.xor" },
    { op: "global.set", index: stateIndex },
  ];
  return [
    ...mix(13n, "i64.shl"),
    ...mix(7n, "i64.shr_u"),
    ...mix(17n, "i64.shl"),
    { op: "global.get", index: stateIndex },
    { op: "i64.const", value: 11n },
    { op: "i64.shr_u" },
    { op: "f64.convert_i64_s" },
    { op: "f64.const", value: 2 ** -53 },
    { op: "f64.mul" },
  ];
}
