// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#2164, #8297) The non-ISO Date string formats, `(ts: i64, mode: i32) -> ref $NativeString`: the legacy
 * `__date_format_string` and the realm's date texts build this one body. No timezone database exists
 * without a host, so every format is UTC. `mode`:
 *
 *   1 toUTCString / toGMTString : `WkDay, DD Mon YYYY HH:mm:ss GMT`  (§21.4.4.43)
 *   2 toString                  : `WkDay Mon DD YYYY HH:mm:ss GMT+0000 (Coordinated Universal Time)`
 *   3 toDateString              : `WkDay Mon DD YYYY`                (§21.4.4.35)
 *   4 toTimeString              : `HH:mm:ss GMT+0000 (Coordinated Universal Time)`
 *   6 toLocaleString            : same as mode 2 (locale-independent fallback)
 *   7 toLocaleDateString        : same as mode 3
 *   8 toLocaleTimeString        : `HH:mm:ss` (no GMT suffix — common Intl-free shape)
 *
 * `ts` is a valid time value: the caller answers "Invalid Date" itself. The answer is `$NativeString(len, off=0,
 * data)` over a buffer sized for the longest format.
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { DATE_MONTH_ABBR, DATE_WEEKDAY_ABBR } from "../../../shared/contracts/date-components.js";
import { emitPackedYear } from "./date-calendar-bodies.js";
import type { NativeStringLayout } from "./string-layouts.js";

/** The `mode` of Date.prototype.toString (ToDateString, §21.4.4.41.4). */
export const DATE_FORMAT_TO_STRING = 2;

const TIME_ZONE_NAME = " GMT+0000 (Coordinated Universal Time)";
const MS_PER_DAY = 86400000n;

// Param 0 $ts (i64), param 1 $mode (i32), then the locals.
const MODE = 1;
const L_BUF = 2, // ref $strData target i16 array
  L_POS = 3, // i32 write cursor
  L_PACKED = 4, // i64 year*10000 + month*100 + day
  L_YEAR = 5, // i64
  L_MSDAY = 6, // i64 [0, 86399999]
  L_DAYS = 7, // i64 floor(ts / MS_PER_DAY)
  L_TMP = 8, // i64 scratch (digit extraction)
  L_DOW = 9, // i32 day-of-week 0..6 (0 = Sunday)
  L_I32 = 10; // i32 scratch (month index / weekday index)

/** `op` of the i64 on the stack and the constant `value`. */
const i64Op = (op: "i64.div_s" | "i64.rem_s", value: bigint): NeutralInstr[] => [{ op: "i64.const", value }, { op }];

/** The fields every format reads: the buffer, the day and its time, the civil year and `month*100+day`, the weekday. */
function decodeTime(dataTypeIdx: number, civilFromDays: readonly NeutralInstr[]): NeutralInstr[] {
  const body: NeutralInstr[] = [
    // Buffer sized for the longest format (toString ~ 64 code units). 72 is safe.
    { op: "i32.const", value: 72 },
    { op: "sequence.new_default", type: dataTypeIdx },
    { op: "local.set", index: L_BUF },
    { op: "i32.const", value: 0 },
    { op: "local.set", index: L_POS },
    // days = floor(ts / MS_PER_DAY)  (floor division, ts may be negative)
    { op: "local.get", index: 0 },
    { op: "i64.const", value: 0n },
    { op: "i64.ge_s" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i64" } },
      then: [{ op: "local.get", index: 0 }, { op: "i64.const", value: MS_PER_DAY }, { op: "i64.div_s" }],
      else: [
        { op: "local.get", index: 0 },
        { op: "i64.const", value: MS_PER_DAY - 1n },
        { op: "i64.sub" },
        { op: "i64.const", value: MS_PER_DAY },
        { op: "i64.div_s" },
      ],
    },
    { op: "local.set", index: L_DAYS },
    // msOfDay = ts - days * MS_PER_DAY
    { op: "local.get", index: 0 },
    { op: "local.get", index: L_DAYS },
    { op: "i64.const", value: MS_PER_DAY },
    { op: "i64.mul" },
    { op: "i64.sub" },
    { op: "local.set", index: L_MSDAY },
    // packed = civil_from_days(days); year = floor(packed / 10000)
    { op: "local.get", index: L_DAYS },
    ...civilFromDays,
    { op: "local.set", index: L_PACKED },
    { op: "local.get", index: L_PACKED },
  ];
  emitPackedYear(body, L_TMP);
  body.push(
    { op: "local.set", index: L_YEAR },
    // packed = packed - year*10000  (month*100+day, always positive, so the field reads truncate safely)
    { op: "local.get", index: L_PACKED },
    { op: "local.get", index: L_YEAR },
    { op: "i64.const", value: 10000n },
    { op: "i64.mul" },
    { op: "i64.sub" },
    { op: "local.set", index: L_PACKED },
    // dow = ((days % 7) + 4 + 7) % 7   (epoch day 0 = Thursday = 4)
    { op: "local.get", index: L_DAYS },
    { op: "i64.const", value: 7n },
    { op: "i64.rem_s" },
    { op: "i32.wrap_i64" },
    { op: "i32.const", value: 4 + 7 },
    { op: "i32.add" },
    { op: "i32.const", value: 7 },
    { op: "i32.rem_s" },
    { op: "local.set", index: L_DOW },
  );
  return body;
}

/** The writers of one format into the buffer, at the cursor. */
function writers(dataTypeIdx: number) {
  const advance = (): NeutralInstr[] => [
    { op: "local.get", index: L_POS },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: L_POS },
  ];
  const char = (code: number): NeutralInstr[] => [
    { op: "local.get", index: L_BUF },
    { op: "local.get", index: L_POS },
    { op: "i32.const", value: code },
    { op: "sequence.set", type: dataTypeIdx },
    ...advance(),
  ];
  const literal = (text: string): NeutralInstr[] => [...text].flatMap((ch) => char(ch.charCodeAt(0)));
  // `width` decimal digits of the non-negative i64 in `source`.
  const digits = (source: number, width: number): NeutralInstr[] =>
    Array.from({ length: width }, (_, d): NeutralInstr[] => {
      const div = 10n ** BigInt(width - 1 - d);
      return [
        { op: "local.get", index: L_BUF },
        { op: "local.get", index: L_POS },
        { op: "local.get", index: source },
        ...(div !== 1n ? i64Op("i64.div_s", div) : []),
        { op: "i64.const", value: 10n },
        { op: "i64.rem_s" },
        { op: "i32.wrap_i64" },
        { op: "i32.const", value: 0x30 },
        { op: "i32.add" },
        { op: "sequence.set", type: dataTypeIdx },
        ...advance(),
      ];
    }).flat();
  // One of `names` by the i32 in `index`: nested ifs, the innermost else index 0.
  const abbreviation = (index: number, names: readonly string[]): NeutralInstr[] =>
    names
      .slice(1)
      .reduce(
        (chain: NeutralInstr[], name, offset) => [
          { op: "local.get", index },
          { op: "i32.const", value: offset + 1 },
          { op: "i32.eq" },
          { op: "if", blockType: { kind: "empty" }, then: literal(name), else: chain },
        ],
        literal(names[0]!),
      );
  return { char, literal, digits, abbreviation };
}
type Writers = ReturnType<typeof writers>;

// Field extraction into the scratch locals: the month index (0..11) and the day of the month.
const monthIndex = (): NeutralInstr[] => [
  { op: "local.get", index: L_PACKED },
  { op: "i64.const", value: 100n },
  { op: "i64.div_s" },
  { op: "i64.const", value: 100n },
  { op: "i64.rem_s" },
  { op: "i64.const", value: 1n },
  { op: "i64.sub" },
  { op: "i32.wrap_i64" },
  { op: "local.set", index: L_I32 },
];
const dayOfMonth = (): NeutralInstr[] => [
  { op: "local.get", index: L_PACKED },
  { op: "i64.const", value: 100n },
  { op: "i64.rem_s" },
  { op: "local.set", index: L_TMP },
];

/**
 * The year as the human-readable formats render it (V8's): a `-` for a negative year, then its magnitude zero-padded
 * to at least 4 digits (5 or 6 for the larger magnitudes) — not the fixed ±6-digit ISO form of toISOString.
 */
function year(w: Writers): NeutralInstr[] {
  return [
    { op: "local.get", index: L_YEAR },
    { op: "i64.const", value: 0n },
    { op: "i64.lt_s" },
    { op: "if", blockType: { kind: "empty" }, then: w.char(0x2d) },
    // L_TMP = abs(year)
    { op: "i64.const", value: 0n },
    { op: "local.get", index: L_YEAR },
    { op: "i64.sub" },
    { op: "local.get", index: L_YEAR },
    { op: "local.get", index: L_YEAR },
    { op: "i64.const", value: 0n },
    { op: "i64.lt_s" },
    { op: "select" },
    { op: "local.set", index: L_TMP },
    // 4 digits up to 9999, 5 up to 99999, else 6 (the spec's largest year is 275760).
    { op: "local.get", index: L_TMP },
    { op: "i64.const", value: 9999n },
    { op: "i64.le_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: w.digits(L_TMP, 4),
      else: [
        { op: "local.get", index: L_TMP },
        { op: "i64.const", value: 99999n },
        { op: "i64.le_s" },
        { op: "if", blockType: { kind: "empty" }, then: w.digits(L_TMP, 5), else: w.digits(L_TMP, 6) },
      ],
    },
  ];
}

/** `HH:mm:ss` of the time of day. */
function time(w: Writers): NeutralInstr[] {
  const field = (divisor: bigint, modulo?: bigint): NeutralInstr[] => [
    { op: "local.get", index: L_MSDAY },
    ...i64Op("i64.div_s", divisor),
    ...(modulo === undefined ? [] : i64Op("i64.rem_s", modulo)),
    { op: "local.set", index: L_TMP },
    ...w.digits(L_TMP, 2),
  ];
  return [...field(3600000n), ...w.char(0x3a), ...field(60000n, 60n), ...w.char(0x3a), ...field(1000n, 60n)];
}

/** `WkDay Mon DD YYYY`. */
const calendarDate = (w: Writers): NeutralInstr[] => [
  ...w.abbreviation(L_DOW, DATE_WEEKDAY_ABBR),
  ...w.char(0x20),
  ...monthIndex(),
  ...w.abbreviation(L_I32, DATE_MONTH_ABBR),
  ...w.char(0x20),
  ...dayOfMonth(),
  ...w.digits(L_TMP, 2),
  ...w.char(0x20),
  ...year(w),
];

/** `WkDay, DD Mon YYYY HH:mm:ss GMT`. */
const utcString = (w: Writers): NeutralInstr[] => [
  ...w.abbreviation(L_DOW, DATE_WEEKDAY_ABBR),
  ...w.literal(", "),
  ...dayOfMonth(),
  ...w.digits(L_TMP, 2),
  ...w.char(0x20),
  ...monthIndex(),
  ...w.abbreviation(L_I32, DATE_MONTH_ABBR),
  ...w.char(0x20),
  ...year(w),
  ...w.char(0x20),
  ...time(w),
  ...w.literal(" GMT"),
];

const isMode = (mode: number): NeutralInstr[] => [
  { op: "local.get", index: MODE },
  { op: "i32.const", value: mode },
  { op: "i32.eq" },
];

/** Each mode's format in its own arm, chosen by nested ifs: 1, then 3 or 7, 4, 8, else 2 and 6. */
function formats(w: Writers): NeutralInstr[] {
  const chain = (cond: NeutralInstr[], then: NeutralInstr[], else_: NeutralInstr[]): NeutralInstr[] => [
    ...cond,
    { op: "if", blockType: { kind: "empty" }, then, else: else_ },
  ];
  const dateOrTime = chain(
    [...isMode(3), ...isMode(7), { op: "i32.or" }],
    calendarDate(w),
    chain(
      isMode(4),
      [...time(w), ...w.literal(TIME_ZONE_NAME)],
      chain(isMode(8), time(w), [...calendarDate(w), ...w.char(0x20), ...time(w), ...w.literal(TIME_ZONE_NAME)]),
    ),
  );
  return chain(isMode(1), utcString(w), dateOrTime);
}

/** The formatter's locals and body. `civilFromDays` turns the i64 day number on the stack into the packed civil date. */
export function buildDateFormatString(
  layout: Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">,
  civilFromDays: readonly NeutralInstr[],
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const dataTypeIdx = layout.nativeStrDataTypeIdx;
  return {
    locals: [
      { name: "$buf", type: { kind: "ref", typeIdx: dataTypeIdx } },
      { name: "$pos", type: { kind: "i32" } },
      { name: "$packed", type: { kind: "i64" } },
      { name: "$year", type: { kind: "i64" } },
      { name: "$msOfDay", type: { kind: "i64" } },
      { name: "$days", type: { kind: "i64" } },
      { name: "$tmp", type: { kind: "i64" } },
      { name: "$dow", type: { kind: "i32" } },
      { name: "$i32", type: { kind: "i32" } },
    ],
    body: [
      ...decodeTime(dataTypeIdx, civilFromDays),
      ...formats(writers(dataTypeIdx)),
      // struct.new $NativeString(len = pos, off = 0, data = buf)
      { op: "local.get", index: L_POS },
      { op: "i32.const", value: 0 },
      { op: "local.get", index: L_BUF },
      { op: "record.new", type: layout.nativeStrTypeIdx },
    ],
  };
}

/**
 * The realm's `js.object.date-to-string(time: f64) -> externref` and (#8903) `js.object.date-format(time: f64, mode:
 * i32) -> externref`: the text of a time value in the format's `mode`, ToDateString (§21.4.4.41.4) for the first, or the
 * `invalid` string ("Invalid Date", an externref the realm builds) for NaN.
 */
export function buildDateText(
  format: FuncHandle,
  mode: NeutralInstr,
  invalid: readonly NeutralInstr[],
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const time: NeutralInstr = { op: "local.get", index: 0 };
  return {
    locals: [],
    body: [
      time,
      time,
      { op: "f64.ne" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "externref" } },
        then: [...invalid],
        else: [
          time,
          // A valid time value is an integral Number within TimeClip's range.
          { op: "i64.trunc_f64_s" },
          mode,
          { op: "call", funcIdx: format },
          { op: "value.from_object" },
        ],
      },
    ],
  };
}
