// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The native string compare: the sign (-1/0/1) of two strings in UTF-16 code-unit order (§7.2.13 step 3, IsLessThan's
 * string arm), the common prefix first and then the length. The ordinary pipeline's `__str_compare`
 * (`codegen/native-strings-basics.ts`) and (#7354 L0a) the Prepared lane's `js.value.string_compare`
 * (`native-dynamic-values.ts`) are this one definition. Both operands are flattened first (a rope or a UTF-8 string
 * becomes a flat WTF-16 string), so the loop always reads code units.
 */
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { i32Const, ifEmpty, increment, localGet, localSet, recordGet, whileLoopInstrs } from "./emit-idioms.js";
import {
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
  type NativeStringLayout,
} from "./string-layouts.js";
import { castFlatReads, flattenLocals } from "./string-flat-params.js";

export type StringCompareLayout = Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">;

const SCRATCH = ["lenA", "lenB", "minLen", "i", "aData", "bData", "aOff", "bOff", "ca", "cb"] as const;
/** The two string parameters, then the scratch locals in `SCRATCH` order. */
const L = {
  a: 0,
  b: 1,
  ...Object.fromEntries(SCRATCH.map((name, offset) => [name, 2 + offset])),
} as Readonly<Record<"a" | "b" | (typeof SCRATCH)[number], number>>;

/** `(a, b) -> i32` over two `$AnyString` parameters: each flattened in place, then compared. */
export function buildStringCompareDefinition(layout: StringCompareLayout, flattenHandle: number): NeutralFunction {
  const data: ValType = { kind: "ref", typeIdx: layout.nativeStrDataTypeIdx };
  return {
    locals: SCRATCH.map((name) => ({ name, type: name.endsWith("Data") ? data : { kind: "i32" } })),
    body: [
      ...flattenLocals(layout.nativeStrTypeIdx, flattenHandle, [L.a, L.b]),
      ...castFlatReads(flatCompare(layout), layout.nativeStrTypeIdx),
    ],
  };
}

/** The compare over two flat strings. */
function flatCompare({ nativeStrTypeIdx: flat, nativeStrDataTypeIdx: data }: StringCompareLayout): NeutralInstr[] {
  const field = (text: number, name: number, into: number) => [localGet(text), recordGet(flat, name), localSet(into)];
  const unit = (units: number, start: number, into: number): NeutralInstr[] => [
    localGet(units),
    localGet(start),
    localGet(L.i),
    { op: "i32.add" },
    { op: "sequence.get_unsigned", type: data },
    localSet(into),
  ];
  /** Returns the order of two numbers, unless they are equal. */
  const decide = (a: number, b: number): NeutralInstr[] =>
    (
      [
        ["i32.lt_u", -1],
        ["i32.gt_u", 1],
      ] as const
    ).flatMap(([op, sign]) => [
      localGet(a),
      localGet(b),
      { op },
      ifEmpty<NeutralInstr>([i32Const(sign), { op: "return" }]),
    ]);
  return [
    ...field(L.a, NATIVE_STR_FIELD_LEN, L.lenA),
    ...field(L.b, NATIVE_STR_FIELD_LEN, L.lenB),
    ...[L.lenA, L.lenB, L.lenA, L.lenB].map(localGet),
    { op: "i32.lt_u" },
    { op: "select" },
    localSet(L.minLen),
    ...field(L.a, NATIVE_STR_FIELD_OFF, L.aOff),
    ...field(L.b, NATIVE_STR_FIELD_OFF, L.bOff),
    ...field(L.a, NATIVE_STR_FIELD_DATA, L.aData),
    ...field(L.b, NATIVE_STR_FIELD_DATA, L.bData),
    i32Const(0),
    localSet(L.i),
    ...whileLoopInstrs<NeutralInstr>([
      localGet(L.i),
      localGet(L.minLen),
      { op: "i32.ge_u" },
      { op: "br_if", depth: 1 },
      ...unit(L.aData, L.aOff, L.ca),
      ...unit(L.bData, L.bOff, L.cb),
      ...decide(L.ca, L.cb),
      ...increment(L.i),
    ]),
    ...decide(L.lenA, L.lenB),
    i32Const(0),
  ];
}
