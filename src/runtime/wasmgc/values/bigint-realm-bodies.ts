// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7732) The Prepared realm's BigInt rows over the canonical narrow / wide carrier: StringToBigInt of a native string
 * (the carrier, or null where the string is no StringIntegerLiteral), NumberToBigInt of an integral f64 within the
 * narrow carrier, and the format of a carrier in a radix. Each composes the shared exact builders; none parses or
 * formats a second time.
 */
import type { FuncHandle, Instr, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import { buildBigIntCtorCarrierRescan } from "./bigint-wide-parse-body.js";
import { buildI64ToStringRadixBody, buildWideBigIntToStringRadixBody } from "./bigint-to-string-bodies.js";
import { buildStringToBigIntBody, buildStringToBigIntLocals } from "./string-to-bigint-body.js";
import type { NativeStringLayout } from "./string-layouts.js";

/** The realm's BigInt carrier types. */
export interface BigIntCarrierTypes {
  readonly narrow: TypeHandle;
  readonly wide: TypeHandle;
  readonly limbs: TypeHandle;
}
type Definition = { readonly locals: LocalDef[]; readonly body: Instr[] };

/** The operand in an anyref local, as the validating scan reads it (the rescan's own slot 1). */
const OPERAND = 1;

/** `(externref) -> externref`: the exact canonical carrier of the native string param 0, or null. */
export function buildBigIntFromStringDefinition(
  layout: NativeStringLayout,
  flatten: FuncHandle,
  carriers: BigIntCarrierTypes,
): Definition {
  const rescan = buildBigIntCtorCarrierRescan(
    {
      str: layout.nativeStrTypeIdx,
      data: layout.nativeStrDataTypeIdx,
      limbs: carriers.limbs,
      wide: carriers.wide,
      narrow: carriers.narrow,
      anyStr: layout.anyStrTypeIdx,
    },
    flatten,
  );
  const invalid: Instr[] = [{ op: "ref.null.extern" }, { op: "return" }];
  return {
    locals: [...rescan.locals, ...buildStringToBigIntLocals(layout)],
    body: [
      { op: "local.get", index: 0 },
      { op: "any.convert_extern" },
      { op: "local.set", index: OPERAND },
      ...buildStringToBigIntBody(layout, flatten, OPERAND, 1 + rescan.locals.length, invalid),
      ...rescan.body,
    ],
  };
}

/** `(f64) -> externref`: the narrow carrier of param 0, an integral number of magnitude below 2^63. */
export function buildBigIntFromNumberDefinition(carriers: BigIntCarrierTypes): Definition {
  return {
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "i64.trunc_sat_f64_s" },
      { op: "struct.new", typeIdx: carriers.narrow },
      { op: "extern.convert_any" },
    ],
  };
}

/** The two formatters `buildBigIntToStringDefinition` dispatches to: `(i64, i32)` and `(anyref, i32)` to externref. */
export const bigIntFormatterDefinitions = (layout: NativeStringLayout, carriers: BigIntCarrierTypes) => ({
  narrow: buildI64ToStringRadixBody({ nativeStr: layout.nativeStrTypeIdx, data: layout.nativeStrDataTypeIdx }),
  wide: buildWideBigIntToStringRadixBody({
    nativeStr: layout.nativeStrTypeIdx,
    data: layout.nativeStrDataTypeIdx,
    wide: carriers.wide,
    limbs: carriers.limbs,
  }),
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
