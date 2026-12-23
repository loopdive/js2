// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8400) Native `escape` (Annex B §B.2.1.1) / `unescape` (§B.2.1.2) bodies, shared by the legacy standalone natives
 * (`src/codegen/escape-native.ts`, #3064) and the realm's global functions (`native-source-objects.ts`). Pure: each
 * builder reads only its bindings. Both take the string as `externref` in param 0, already ToString-converted by the
 * caller, and answer a fresh flat native string as `externref`. Both work on UTF-16 code units: no transcoding, no
 * surrogate pairing, no error case.
 *
 * - `escape`: a code unit of the unreserved set `A-Z a-z 0-9 @ * _ + - . /` is copied; one of 256 or more becomes
 *   `%uWXYZ`, any other `%XY` (uppercase hex digits).
 * - `unescape`: at a `%`, `%uXXXX` (four hex digits, when the string has them) or `%XX` (two) decodes to the one code
 *   unit they spell; otherwise the `%` is copied. Hex digits match in either case.
 */
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  counterLoopInstrs,
  equals,
  i32Const,
  i32Local,
  ifEmpty,
  inRangeInstrs,
  increment,
  localGet,
  localSet,
  localSlotTable,
  shifted,
} from "./emit-idioms.js";
import { NATIVE_STR_FIELD_LEN, flatStringField, nativeStringBoundsInstrs } from "./string-layouts.js";
import {
  C_LC_A,
  C_LC_Z,
  C_NINE,
  C_UC_A,
  C_UC_Z,
  C_ZERO,
  hexDigitCodeUnit,
  hexDigitValue,
} from "./string-number-grammar.js";

export interface EscapeBindings {
  readonly nativeStrTypeIdx: number;
  readonly nativeStrDataTypeIdx: number;
  /** Instructions that read param 0 (a primitive string carried as `externref`) and leave a flat native string. */
  readonly flatString: () => readonly NeutralInstr[];
}

export interface EscapeDefinition {
  readonly locals: LocalDef[];
  readonly body: NeutralInstr[];
}

const PERCENT = 0x25;
const LC_U = 0x75;

/** §B.2.1.1 step 4's unreserved set: `A-Z a-z 0-9 @ * _ + - . /`, as ranges and single code units. */
const UNRESERVED: readonly (readonly [number, number] | number)[] = [
  [C_UC_A, C_UC_Z],
  [C_LC_A, C_LC_Z],
  [C_ZERO, C_NINE],
  0x40 /* @ */,
  0x2a /* * */,
  0x5f /* _ */,
  0x2b /* + */,
  0x2d /* - */,
  0x2e /* . */,
  0x2f /* / */,
];

/** The code unit in local `c` is in the unreserved set, as an i32. */
function isUnreserved(c: number): NeutralInstr[] {
  const test = (member: (typeof UNRESERVED)[number]): NeutralInstr[] =>
    typeof member === "number" ? equals(c, member) : inRangeInstrs([localGet(c)], member[0], member[1]);
  return UNRESERVED.flatMap((member, index) => (index === 0 ? test(member) : [...test(member), { op: "i32.or" }]));
}

/**
 * The scan both bodies share over param 0's code units: its frame after the parameter (the flat input, its data and
 * end, the cursor, the current code unit, the output buffer and its fill, then the body's `extra` locals) and the
 * instruction makers over it.
 */
function stringScan<E extends string>(
  { nativeStrTypeIdx, nativeStrDataTypeIdx, flatString }: EscapeBindings,
  extra: { readonly [P in E]: LocalDef },
) {
  const dataRef: ValType = { kind: "ref", typeIdx: nativeStrDataTypeIdx };
  const { at, locals } = localSlotTable(1, {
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
  return {
    at,
    locals,
    unitAt,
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
    /** `out[n++] = unit`. */
    put: (unit: readonly NeutralInstr[]): NeutralInstr[] => [
      localGet(at.out),
      localGet(at.n),
      ...unit,
      { op: "sequence.set", type: nativeStrDataTypeIdx },
      ...increment(at.n),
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

/** `escape(string)`: `(externref) -> externref`, §B.2.1.1. */
export function buildEscapeDefinition(bindings: EscapeBindings): EscapeDefinition {
  const scan = stringScan(bindings, {});
  const { c } = scan.at;
  /** The hex digit of `c`'s nibble `shift` bits up, as a code unit. */
  const hex = (shift: number): NeutralInstr[] => hexDigitCodeUnit(shifted(c, shift, 0xf));
  const percent = (...units: readonly NeutralInstr[][]): NeutralInstr[] =>
    [[i32Const(PERCENT)], ...units].flatMap(scan.put);
  return {
    locals: scan.locals,
    body: [
      // Every code unit may become the six of `%uWXYZ`.
      ...scan.prelude([i32Const(6), { op: "i32.mul" }]),
      ...scan.loop([
        ...isUnreserved(c),
        ifEmpty(scan.put([localGet(c)]), [
          localGet(c),
          i32Const(0x100),
          { op: "i32.ge_u" },
          ifEmpty(percent([i32Const(LC_U)], hex(12), hex(8), hex(4), hex(0)), percent(hex(4), hex(0))),
        ]),
      ]),
      ...scan.answer(),
    ],
  };
}

/** `unescape(string)`: `(externref) -> externref`, §B.2.1.2. */
export function buildUnescapeDefinition(bindings: EscapeBindings): EscapeDefinition {
  // Beyond the frame: the code unit being classified, up to four digit values, and whether `%uXXXX` decoded.
  const scan = stringScan(bindings, {
    ch: i32Local("ch"),
    d0: i32Local("d0"),
    d1: i32Local("d1"),
    d2: i32Local("d2"),
    d3: i32Local("d3"),
    done: i32Local("done"),
  });
  const { c, i, end, ch, done } = scan.at;
  const digits = [scan.at.d0, scan.at.d1, scan.at.d2, scan.at.d3];
  /** The string has `units` code units from `i` on. */
  const has = (units: number): NeutralInstr[] => [
    localGet(i),
    i32Const(units - 1),
    { op: "i32.add" },
    localGet(end),
    { op: "i32.lt_s" },
  ];
  /**
   * Reads the `count` code units from `i + first` as hex digits; when every one is, `c` becomes the code unit they
   * spell, `i` moves to the last of them, and `then` runs.
   */
  const decode = (first: number, count: number, then: readonly NeutralInstr[]): NeutralInstr[] => {
    const used = digits.slice(0, count);
    return [
      ...used.flatMap((digit, k) => [...hexDigitValue(scan.unitAt(first + k), ch), localSet(digit)]),
      ...used.flatMap((digit, k) => [
        localGet(digit),
        i32Const(0),
        { op: "i32.ge_s" } as NeutralInstr,
        ...(k === 0 ? [] : [{ op: "i32.and" } as NeutralInstr]),
      ]),
      ifEmpty([
        ...used.flatMap((digit, k) => [
          localGet(digit),
          ...(k === count - 1 ? [] : [i32Const(4 * (count - 1 - k)), { op: "i32.shl" } as NeutralInstr]),
          ...(k === 0 ? [] : [{ op: "i32.or" } as NeutralInstr]),
        ]),
        localSet(c),
        ...increment(i, first + count - 1),
        ...then,
      ]),
    ];
  };
  return {
    locals: scan.locals,
    body: [
      // The answer is never longer than the input.
      ...scan.prelude([]),
      ...scan.loop([
        ...equals(c, PERCENT),
        ifEmpty([
          i32Const(0),
          localSet(done),
          ...has(6),
          ifEmpty([
            ...scan.unitAt(1),
            i32Const(LC_U),
            { op: "i32.eq" },
            ifEmpty(decode(2, 4, [i32Const(1), localSet(done)])),
          ]),
          localGet(done),
          { op: "i32.eqz" },
          ifEmpty([...has(3), ifEmpty(decode(1, 2, []))]),
        ]),
        ...scan.put([localGet(c)]),
      ]),
      ...scan.answer(),
    ],
  };
}
