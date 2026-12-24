// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8400, #8572) The scan of a body that rewrites a string code unit by code unit into a fresh flat native string:
 * Annex B's `escape` / `unescape` (`escape-bodies.ts`), the URI functions (`uri-bodies.ts`), (#8903) `RegExp.escape`
 * (`regexp-escape-body.ts`) and `toWellFormed` (`string-well-formed-body.ts`). Param 0 is the string as `externref`,
 * already ToString-converted by the caller.
 */
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  counterLoopInstrs,
  equals,
  i32Const,
  i32If,
  i32Local,
  ifEmpty,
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
  readonly flatString: () => readonly NeutralInstr[];
}

export interface StringScanDefinition {
  readonly locals: LocalDef[];
  readonly body: NeutralInstr[];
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

/** The first code unit of each surrogate half; a half spans 0x400. */
export const HIGH_SURROGATE = 0xd800;
export const LOW_SURROGATE = 0xdc00;
/** Whether the code unit `unit` leaves lies in the surrogate half that begins at `first`, as an i32. */
export const inSurrogateHalf = (unit: readonly NeutralInstr[], first: number): NeutralInstr[] => [
  ...unit,
  i32Const(0xfc00),
  { op: "i32.and" },
  i32Const(first),
  { op: "i32.eq" },
];

/** The code unit in local `c` is in `set`, as an i32. */
export function inCodeUnitSet(c: number, set: CodeUnitSet): NeutralInstr[] {
  const test = (member: CodeUnitSet[number]): NeutralInstr[] =>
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
  const unitAt = (offset: number): NeutralInstr[] => [
    localGet(at.data),
    localGet(at.i),
    ...(offset === 0 ? [] : [i32Const(offset), { op: "i32.add" } as NeutralInstr]),
    { op: "sequence.get_unsigned", type: nativeStrDataTypeIdx },
  ];
  /** `out[n++] = unit`. */
  const put = (unit: readonly NeutralInstr[]): NeutralInstr[] => [
    localGet(at.out),
    localGet(at.n),
    ...unit,
    { op: "sequence.set", type: nativeStrDataTypeIdx },
    ...increment(at.n),
  ];
  return {
    at,
    locals,
    unitAt,
    put,
    /** `flat = flatten(param 0)`, its bounds, `out = new data[flat.len <capacity>]`, `n = 0`. */
    prelude: (capacity: readonly NeutralInstr[]): NeutralInstr[] => [
      ...flatString(),
      localSet(at.flat),
      ...nativeStringBoundsInstrs(nativeStrTypeIdx, at.flat, at.data, at.i, at.end),
      ...flatStringField(at.flat, nativeStrTypeIdx, NATIVE_STR_FIELD_LEN),
      ...capacity,
      { op: "sequence.new_default", type: nativeStrDataTypeIdx },
      localSet(at.out),
      i32Const(0),
      localSet(at.n),
    ],
    /** `for (; i < end; i++) { c = data[i]; step }`. */
    loop: (step: readonly NeutralInstr[]): NeutralInstr[] =>
      counterLoopInstrs({ i: at.i, bound: [localGet(at.end)], body: [...unitAt(0), localSet(at.c), ...step] }),
    /**
     * The step for the code unit `c`: a surrogate pair at `i` is copied, and `i` moves to its second unit; a surrogate
     * outside a pair takes `lone`, any other unit `other`.
     */
    bySurrogate: (lone: NeutralInstr[], other: NeutralInstr[]): NeutralInstr[] => [
      ...inRangeInstrs([localGet(at.c)], HIGH_SURROGATE, LOW_SURROGATE + 0x3ff),
      ifEmpty(
        [
          ...inSurrogateHalf([localGet(at.c)], HIGH_SURROGATE),
          i32If(
            [
              ...[localGet(at.i), i32Const(1), { op: "i32.add" } as NeutralInstr, localGet(at.end)],
              { op: "i32.lt_s" },
              i32If(inSurrogateHalf(unitAt(1), LOW_SURROGATE), [i32Const(0)]),
            ],
            [i32Const(0)],
          ),
          ifEmpty([...put([localGet(at.c)]), ...put(unitAt(1)), ...increment(at.i)], lone),
        ],
        other,
      ),
    ],
    /** The answer: `$NativeString(len = n, off = 0, data = out)` as `externref`. */
    answer: (): NeutralInstr[] => [
      localGet(at.n),
      i32Const(0),
      localGet(at.out),
      { op: "record.new", type: nativeStrTypeIdx },
      { op: "value.from_object" },
    ],
  };
}
