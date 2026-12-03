// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7732) The Prepared realm's BigInt rows over the canonical narrow / wide carrier: StringToBigInt of a native string
 * (the carrier, or null where the string is no StringIntegerLiteral), NumberToBigInt of an integral f64 within the
 * narrow carrier, and the format of a carrier in a radix. Each composes the shared exact builders; none parses or
 * formats a second time.
 */
import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";
import type { BigIntCarrierTypes } from "./bigint-carrier-body.js";
import { boxBigIntInstrs } from "./bigint-primitive-bodies.js";
import { buildExactBigIntFromStringBody, buildExactBigIntFromStringLocals } from "./bigint-wide-parse-body.js";
import { buildI64ToStringRadixDefinition, buildWideBigIntToStringRadixDefinition } from "./bigint-to-string-bodies.js";
import { buildStringToBigIntBody, buildStringToBigIntLocals } from "./string-to-bigint-body.js";
import type { NativeStringLayout } from "./string-layouts.js";

type Definition = { readonly locals: LocalDef[]; readonly body: Instr[] };

// Locals of `bigint-from-string` (param 0 is the native string): the operand, the validated low 64 bits, the
// validator's slots (its flat string first), then the exact scan's.
const OPERAND = 1;
const LOW64 = 2;
const VALIDATOR = 3;
const VALIDATOR_FLAT = VALIDATOR;

/** `(externref) -> externref`: the exact canonical carrier of the native string param 0, or null. */
export function buildBigIntFromStringDefinition(
  layout: NativeStringLayout,
  flatten: FuncHandle,
  carriers: BigIntCarrierTypes,
): Definition {
  const validator = buildStringToBigIntLocals(layout);
  const invalid: Instr[] = [{ op: "ref.null.extern" }, { op: "return" }];
  return {
    locals: [
      { name: "operand", type: { kind: "anyref" } },
      { name: "low64", type: { kind: "i64" } },
      ...validator,
      ...buildExactBigIntFromStringLocals(layout, carriers),
    ],
    body: [
      { op: "local.get", index: 0 },
      { op: "any.convert_extern" },
      { op: "local.set", index: OPERAND },
      ...buildStringToBigIntBody(layout, flatten, OPERAND, VALIDATOR, invalid),
      { op: "local.set", index: LOW64 },
      ...buildExactBigIntFromStringBody(layout, carriers, VALIDATOR_FLAT, LOW64, VALIDATOR + validator.length),
    ],
  };
}

/** `(f64) -> externref`: the narrow carrier of param 0, an integral number of magnitude below 2^63. */
export function buildBigIntFromNumberDefinition(carriers: BigIntCarrierTypes): Definition {
  return {
    locals: [{ name: "low64", type: { kind: "i64" } }],
    body: [
      { op: "local.get", index: 0 },
      { op: "i64.trunc_sat_f64_s" },
      { op: "local.set", index: 1 },
      ...boxBigIntInstrs(carriers.narrow, 1),
    ],
  };
}

/** The two formatters `buildBigIntToStringDefinition` dispatches to: `(i64, i32)` and `(anyref, i32)` to externref. */
export const bigIntFormatterDefinitions = (layout: NativeStringLayout, carriers: BigIntCarrierTypes) => ({
  narrow: buildI64ToStringRadixDefinition(layout),
  wide: buildWideBigIntToStringRadixDefinition(layout, carriers),
});

/** `(externref, f64) -> externref`: the format of the carrier param 0 in the radix param 1 (an integer 2–36). */
export function buildBigIntToStringDefinition(
  carriers: BigIntCarrierTypes,
  formatters: { readonly narrow: FuncHandle; readonly wide: FuncHandle },
): Definition {
  const radix: Instr[] = [{ op: "local.get", index: 1 }, { op: "i32.trunc_sat_f64_s" }];
  return {
    locals: [{ name: "carrier", type: { kind: "anyref" } }],
    body: [
      { op: "local.get", index: 0 },
      { op: "any.convert_extern" },
      { op: "local.tee", index: 2 },
      { op: "ref.test", typeIdx: carriers.wide },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "externref" } },
        then: [{ op: "local.get", index: 2 }, ...radix, { op: "call", funcIdx: formatters.wide }],
        else: [
          { op: "local.get", index: 2 },
          { op: "ref.cast", typeIdx: carriers.narrow },
          { op: "struct.get", typeIdx: carriers.narrow, fieldIdx: 0 },
          ...radix,
          { op: "call", funcIdx: formatters.narrow },
        ],
      },
    ],
  };
}
