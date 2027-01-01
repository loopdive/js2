// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { counterLoopInstrs, i32Const, i32Local, localGet as L, localSet } from "./emit-idioms.js";
import type { NativeNumberFormatBody } from "./number-format-bodies.js";

export interface NumberFormatStringTypes {
  readonly dataTypeIdx: number;
  readonly nativeStringTypeIdx: number;
  readonly anyStringTypeIdx: number;
}
const TRUNC: NeutralInstr = { op: "i32.trunc_sat_f64_s" };

export function buildNumberFormatNewBody(types: NumberFormatStringTypes): NativeNumberFormatBody {
  return { locals: [], body: [L(0), TRUNC, { op: "sequence.new_default", type: types.dataTypeIdx }] };
}
export function buildNumberFormatGetBody(types: NumberFormatStringTypes): NativeNumberFormatBody {
  return {
    locals: [],
    body: [L(0), L(1), TRUNC, { op: "sequence.get_unsigned", type: types.dataTypeIdx }, { op: "f64.convert_i32_u" }],
  };
}
export function buildNumberFormatSetBody(types: NumberFormatStringTypes): NativeNumberFormatBody {
  return { locals: [], body: [L(0), L(1), TRUNC, L(2), TRUNC, { op: "sequence.set", type: types.dataTypeIdx }] };
}
/** `[] -> [string]`: the first `length` units of `buffer` as a flat string. The locals are {@link firstUnitsLocals} from `first` on. */
export function firstUnits(
  { dataTypeIdx: type, nativeStringTypeIdx }: NumberFormatStringTypes,
  buffer: number,
  length: number,
  first: number,
): NeutralInstr[] {
  const [out, i] = [first, first + 1];
  return [
    L(length),
    { op: "sequence.new_default", type },
    localSet(out),
    i32Const(0),
    localSet(i),
    ...counterLoopInstrs<NeutralInstr>({
      i,
      bound: [L(length)],
      body: [L(out), L(i), L(buffer), L(i), { op: "sequence.get_unsigned", type }, { op: "sequence.set", type }],
    }),
    L(length),
    i32Const(0),
    L(out),
    { op: "record.new", type: nativeStringTypeIdx },
  ];
}
export const firstUnitsLocals = (types: NumberFormatStringTypes): LocalDef[] => [
  { name: "out", type: { kind: "ref", typeIdx: types.dataTypeIdx } },
  i32Local("i"),
];

export function buildNumberFormatFinBody(types: NumberFormatStringTypes): NativeNumberFormatBody {
  const [buffer, lengthF64, length] = [0, 1, 2];
  return {
    locals: [i32Local("len"), ...firstUnitsLocals(types)],
    body: [L(lengthF64), TRUNC, localSet(length), ...firstUnits(types, buffer, length, length + 1)],
  };
}
export function buildNumberFormatRadixThunkBody(radixBody: FuncHandle): NativeNumberFormatBody {
  return { locals: [], body: [L(0), L(1), { op: "call", funcIdx: radixBody }, { op: "value.from_object" }] };
}
