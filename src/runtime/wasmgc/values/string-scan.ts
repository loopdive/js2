// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8400, #8572) The scan of a body that rewrites a string code unit by code unit into a fresh flat native string:
 * Annex B's `escape` / `unescape` (`escape-bodies.ts`) and the URI functions (`uri-bodies.ts`). Param 0 is the
 * string as `externref`, already ToString-converted by the caller.
 */
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { neutralToGc } from "../../../wasm/physical/neutral-to-gc.js";
import {
  counterLoopInstrs,
  equals,
  i32Const,
  i32Local,
  increment,
  inRangeInstrs,
  localGet,
  localSet,
  localSlotTable,
} from "./emit-idioms.js";
import { NATIVE_STR_FIELD_LEN, flatStringField, nativeStringBoundsInstrs } from "./string-layouts.js";
import { C_LC_A, C_LC_Z, C_NINE, C_UC_A, C_UC_Z, C_ZERO } from "./string-number-grammar.js";

export interface StringScanBindings {
  readonly nativeStrTypeIdx: number;
  readonly nativeStrDataTypeIdx: number;
  /** Instructions that read param 0 (a primitive string carried as `externref`) and leave a flat native string. */
  readonly flatString: () => readonly Instr[];
}

export interface StringScanDefinition {
  readonly locals: LocalDef[];
  readonly body: Instr[];
}

/** A set of code units, as ranges and single ones. */
export type CodeUnitSet = readonly (readonly [number, number] | number)[];

/** `A-Z a-z 0-9`, which every set of these bodies holds. */
export const ALPHANUMERIC: CodeUnitSet = [
  [C_UC_A, C_UC_Z],
  [C_LC_A, C_LC_Z],
  [C_ZERO, C_NINE],
];
export const PERCENT = 0x25;

/** The code unit in local `c` is in `set`, as an i32. */
export function inCodeUnitSet(c: number, set: CodeUnitSet): Instr[] {
  const test = (member: CodeUnitSet[number]): Instr[] =>
    typeof member === "number" ? equals(c, member) : inRangeInstrs([localGet(c)], member[0], member[1]);
  return set.flatMap((member, index) => (index === 0 ? test(member) : [...test(member), { op: "i32.or" }]));
}

/**
 * The scan's frame after the body's `params` parameters (the flat input, its data and end, the cursor, the current
 * code unit, the output buffer and its fill, then the body's `extra` locals) and the instruction makers over it.
 */
export function stringScan<E extends string>(
  { nativeStrTypeIdx, nativeStrDataTypeIdx, flatString }: StringScanBindings,
  extra: { readonly [P in E]: LocalDef },
  params = 1,
) {
  const dataRef: ValType = { kind: "ref", typeIdx: nativeStrDataTypeIdx };
  const { at, locals } = localSlotTable(params, {
    flat: { name: "flat", type: { kind: "ref", typeIdx: nativeStrTypeIdx } },
    data: { name: "data", type: dataRef },
    end: i32Local("end"),
    i: i32Local("i"),
    c: i32Local("c"),
    out: { name: "out", type: dataRef },
    n: i32Local("n"),
    ...extra,
  });
  /** `data[i + offset]`, pushed. */
  const unitAt = (offset: number): Instr[] => [
    localGet(at.data),
    localGet(at.i),
    ...(offset === 0 ? [] : [i32Const(offset), { op: "i32.add" } as Instr]),
    { op: "array.get_u", typeIdx: nativeStrDataTypeIdx },
  ];
  return {
    at,
    locals,
    unitAt,
    /** `flat = flatten(param 0)`, its bounds, `out = new data[flat.len <capacity>]`, `n = 0`. */
    prelude: (capacity: readonly Instr[]): Instr[] => [
      ...flatString(),
      localSet(at.flat),
      ...nativeStringBoundsInstrs(nativeStrTypeIdx, at.flat, at.data, at.i, at.end),
      ...neutralToGc(flatStringField(at.flat, nativeStrTypeIdx, NATIVE_STR_FIELD_LEN)),
      ...capacity,
      { op: "array.new_default", typeIdx: nativeStrDataTypeIdx },
      localSet(at.out),
      i32Const(0),
      localSet(at.n),
    ],
    /** `for (; i < end; i++) { c = data[i]; step }`. */
    loop: (step: readonly Instr[]): Instr[] =>
      counterLoopInstrs({ i: at.i, bound: [localGet(at.end)], body: [...unitAt(0), localSet(at.c), ...step] }),
    /** `out[n++] = unit`. */
    put: (unit: readonly Instr[]): Instr[] => [
      localGet(at.out),
      localGet(at.n),
      ...unit,
      { op: "array.set", typeIdx: nativeStrDataTypeIdx },
      ...increment(at.n),
    ],
    /** The answer: `$NativeString(len = n, off = 0, data = out)` as `externref`. */
    answer: (): Instr[] => [
      localGet(at.n),
      i32Const(0),
      localGet(at.out),
      { op: "struct.new", typeIdx: nativeStrTypeIdx },
      { op: "extern.convert_any" },
    ],
  };
}
