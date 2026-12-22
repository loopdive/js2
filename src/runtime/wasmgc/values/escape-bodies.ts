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
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { counterLoopInstrs, i32Const, ifEmpty, localGet, localSet, localSlotTable } from "./emit-idioms.js";
import { NATIVE_STR_FIELD_LEN, nativeStrField, nativeStringBoundsInstrs } from "./string-layouts.js";
import { C_LC_A, C_LC_F, C_LC_Z, C_NINE, C_UC_A, C_UC_Z, C_ZERO, hexDigitCodeUnit } from "./string-number-grammar.js";

export interface EscapeBindings {
  readonly nativeStrTypeIdx: number;
  readonly nativeStrDataTypeIdx: number;
  /** Instructions that read param 0 (a primitive string carried as `externref`) and leave a flat native string. */
  readonly flatString: () => readonly Instr[];
}

export interface EscapeDefinition {
  readonly locals: LocalDef[];
  readonly body: Instr[];
}

const I32: ValType = { kind: "i32" };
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

/** `lo <= value <= hi` as an i32 (`value` is emitted twice, so it must be a pure read). */
function inRange(value: readonly Instr[], lo: number, hi: number): Instr[] {
  return [...value, i32Const(lo), { op: "i32.ge_u" }, ...value, i32Const(hi), { op: "i32.le_u" }, { op: "i32.and" }];
}

/** The code unit in local `c` is in the unreserved set, as an i32. */
function isUnreserved(c: number): Instr[] {
  const test = (member: (typeof UNRESERVED)[number]): Instr[] =>
    typeof member === "number"
      ? [localGet(c), i32Const(member), { op: "i32.eq" }]
      : inRange([localGet(c)], member[0], member[1]);
  return UNRESERVED.flatMap((member, index) => (index === 0 ? test(member) : [...test(member), { op: "i32.or" }]));
}

/**
 * The scan both bodies share over param 0's code units: its frame after the parameter (the flat input, its data and
 * end, the cursor, the current code unit, the output buffer and its fill) and the instruction makers over it.
 */
function stringScan({ nativeStrTypeIdx, nativeStrDataTypeIdx, flatString }: EscapeBindings) {
  const dataRef: ValType = { kind: "ref", typeIdx: nativeStrDataTypeIdx };
  const { at, locals } = localSlotTable(1, {
    flat: { name: "flat", type: { kind: "ref", typeIdx: nativeStrTypeIdx } },
    data: { name: "data", type: dataRef },
    end: { name: "end", type: I32 },
    i: { name: "i", type: I32 },
    c: { name: "c", type: I32 },
    out: { name: "out", type: dataRef },
    n: { name: "n", type: I32 },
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
      ...nativeStrField(at.flat, nativeStrTypeIdx, NATIVE_STR_FIELD_LEN),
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
      localGet(at.n),
      i32Const(1),
      { op: "i32.add" },
      localSet(at.n),
    ],
    /** The answer: `$NativeString(len = n, off = 0, data = out)` as `externref`. */
    answer: [
      localGet(at.n),
      i32Const(0),
      localGet(at.out),
      { op: "struct.new", typeIdx: nativeStrTypeIdx },
      { op: "extern.convert_any" },
    ] as Instr[],
  };
}

/** `escape(string)`: `(externref) -> externref`, §B.2.1.1. */
export function buildEscapeDefinition(bindings: EscapeBindings): EscapeDefinition {
  const scan = stringScan(bindings);
  const { c } = scan.at;
  /** The hex digit of `c`'s nibble `shift` bits up, as a code unit. */
  const hex = (shift: number): Instr[] =>
    hexDigitCodeUnit([
      localGet(c),
      ...(shift === 0 ? [] : [i32Const(shift), { op: "i32.shr_u" } as Instr]),
      i32Const(0xf),
      { op: "i32.and" },
    ]);
  const percent = (...units: readonly Instr[][]): Instr[] => [[i32Const(PERCENT)], ...units].flatMap(scan.put);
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
      ...scan.answer,
    ],
  };
}

/** `unescape(string)`: `(externref) -> externref`, §B.2.1.2. */
export function buildUnescapeDefinition(bindings: EscapeBindings): EscapeDefinition {
  const scan = stringScan(bindings);
  const { c, i, end } = scan.at;
  // Beyond the frame: the code unit being classified, up to four digit values, and whether `%uXXXX` decoded.
  const { at, locals } = localSlotTable(scan.locals.length + 1, {
    ch: { name: "ch", type: I32 },
    d0: { name: "d0", type: I32 },
    d1: { name: "d1", type: I32 },
    d2: { name: "d2", type: I32 },
    d3: { name: "d3", type: I32 },
    done: { name: "done", type: I32 },
  });
  const digits = [at.d0, at.d1, at.d2, at.d3];
  const lower: Instr[] = [localGet(at.ch), i32Const(0x20), { op: "i32.or" }];
  /** The value of the hex digit `unit` leaves (0–15), or -1: `ch = unit; '0'..'9' ? ch - '0' : 'a'..'f' of `ch | 0x20` ? that - ('a' - 10) : -1`. */
  const hexValue = (unit: readonly Instr[]): Instr[] => [
    ...unit,
    localSet(at.ch),
    localGet(at.ch),
    i32Const(C_ZERO),
    { op: "i32.sub" },
    ...lower,
    i32Const(C_LC_A - 10),
    { op: "i32.sub" },
    i32Const(-1),
    ...inRange(lower, C_LC_A, C_LC_F),
    { op: "select" },
    ...inRange([localGet(at.ch)], C_ZERO, C_NINE),
    { op: "select" },
  ];
  /** The string has `units` code units from `i` on. */
  const has = (units: number): Instr[] => [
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
  const decode = (first: number, count: number, then: readonly Instr[]): Instr[] => {
    const used = digits.slice(0, count);
    return [
      ...used.flatMap((digit, k) => [...hexValue(scan.unitAt(first + k)), localSet(digit)]),
      ...used.flatMap((digit, k) => [
        localGet(digit),
        i32Const(0),
        { op: "i32.ge_s" } as Instr,
        ...(k === 0 ? [] : [{ op: "i32.and" } as Instr]),
      ]),
      ifEmpty([
        ...used.flatMap((digit, k) => [
          localGet(digit),
          ...(k === count - 1 ? [] : [i32Const(4 * (count - 1 - k)), { op: "i32.shl" } as Instr]),
          ...(k === 0 ? [] : [{ op: "i32.or" } as Instr]),
        ]),
        localSet(c),
        localGet(i),
        i32Const(first + count - 1),
        { op: "i32.add" },
        localSet(i),
        ...then,
      ]),
    ];
  };
  return {
    locals: [...scan.locals, ...locals],
    body: [
      // The answer is never longer than the input.
      ...scan.prelude([]),
      ...scan.loop([
        localGet(c),
        i32Const(PERCENT),
        { op: "i32.eq" },
        ifEmpty([
          i32Const(0),
          localSet(at.done),
          ...has(6),
          ifEmpty([
            ...scan.unitAt(1),
            i32Const(LC_U),
            { op: "i32.eq" },
            ifEmpty(decode(2, 4, [i32Const(1), localSet(at.done)])),
          ]),
          localGet(at.done),
          { op: "i32.eqz" },
          ifEmpty([...has(3), ifEmpty(decode(1, 2, []))]),
        ]),
        ...scan.put([localGet(c)]),
      ]),
      ...scan.answer,
    ],
  };
}
