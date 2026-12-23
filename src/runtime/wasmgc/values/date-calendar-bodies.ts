// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { dateTimeClip, dateTimeValue } from "./date-time-clip.js";

interface CalendarDefinition {
  readonly locals: LocalDef[];
  readonly body: NeutralInstr[];
}

// ─── Packed civil-date decode (negative-year safe) ──────────────────────────
//
// `__date_civil_from_days` returns `packed = year*10000 + month*100 + day`
// with month ∈ [1,12], day ∈ [1,31] (so the low four digits `month*100+day`
// are always in [101, 1231], i.e. strictly positive). For years < 0 the whole
// packed value is negative, and Wasm's `i64.div_s` / `i64.rem_s` truncate
// toward zero — which corrupts the low digits (e.g. packed=-9899 for year -1
// gives `-9899/10000 = 0` and `-9899%100 = -99`). Spec years run from about
// -271821 to 275760 (§21.4.1.1), so negative years are reachable.
//
// The decode therefore floors: `year = floor(packed/10000)` and
// `mmdd = packed - year*10000` (guaranteed in [101, 1231]); `month = mmdd/100`,
// `day = mmdd%100`. These emitters produce that decode given `packed` already
// on the stack (consumed) and write the requested field. They assume the value
// is `__date_civil_from_days`'s output so `mmdd` is non-negative.

/** A neutral or a GC body: both take plain instructions. */
interface PlainSink {
  push(...instrs: PlainInstr[]): unknown;
}

/**
 * Emit `floor(packed / 10000)` (the calendar year) from a packed civil value
 * on the stack. `tmpLocal` is a scratch i64 local. Leaves the year i64 on the
 * stack.
 */
export function emitPackedYear(out: PlainSink, tmpLocal: number): void {
  // tmp = packed
  out.push({ op: "local.tee", index: tmpLocal });
  // q = packed / 10000  (trunc toward zero)
  out.push({ op: "i64.const", value: 10000n }, { op: "i64.div_s" });
  // if packed < 0 and packed % 10000 != 0, subtract 1 to floor.
  // correction = (packed % 10000 != 0) && (packed < 0) ? 1 : 0
  out.push(
    // q is on the stack; compute the correction and subtract it.
    { op: "local.get", index: tmpLocal }, // packed
    { op: "i64.const", value: 10000n },
    { op: "i64.rem_s" }, // packed % 10000
    { op: "i64.const", value: 0n },
    { op: "i64.ne" }, // hasRem (i32)
    { op: "local.get", index: tmpLocal },
    { op: "i64.const", value: 0n },
    { op: "i64.lt_s" }, // isNeg (i32)
    { op: "i32.and" }, // correction (i32: 0/1)
    { op: "i64.extend_i32_s" },
    { op: "i64.sub" }, // q - correction = floor(packed/10000)
  );
}

/**
 * Emit `packed - floor(packed/10000)*10000` (the `month*100+day` low part,
 * always in [101, 1231]) from a packed civil value on the stack. `tmpLocal`
 * holds the packed value; `yearTmp` is a scratch i64 local for the floored
 * year. Leaves the `mmdd` i64 on the stack.
 */
export function emitPackedMmdd(out: PlainSink, tmpLocal: number, yearTmp: number): void {
  emitPackedYear(out, tmpLocal); // floor year on stack; packed in tmpLocal
  out.push({ op: "local.set", index: yearTmp });
  // mmdd = packed - year*10000
  out.push(
    { op: "local.get", index: tmpLocal },
    { op: "local.get", index: yearTmp },
    { op: "i64.const", value: 10000n },
    { op: "i64.mul" },
    { op: "i64.sub" },
  );
}

/** Howard Hinnant civil_from_days on days since the epoch: `year * 10000 + month * 100 + day` (month 1-12). */
export function buildDateCivilFromDays(): CalendarDefinition {
  const body: NeutralInstr[] = [];

  // z += 719468  (shift epoch from 1970-01-01 to 0000-03-01)
  body.push(
    { op: "local.get", index: 0 },
    { op: "i64.const", value: 719468n },
    { op: "i64.add" },
    { op: "local.set", index: 0 },
  );

  // era = (z >= 0 ? z : z - 146096) / 146097
  // We use i64.div_s which floors toward zero, so we need the adjustment
  body.push(
    { op: "local.get", index: 0 },
    { op: "i64.const", value: 0n },
    { op: "i64.ge_s" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i64" } },
      then: [{ op: "local.get", index: 0 }],
      else: [{ op: "local.get", index: 0 }, { op: "i64.const", value: 146096n }, { op: "i64.sub" }],
    },
    { op: "i64.const", value: 146097n },
    { op: "i64.div_s" },
    { op: "local.set", index: 1 }, // era
  );

  // doe = z - era * 146097  (day of era, [0, 146096])
  body.push(
    { op: "local.get", index: 0 },
    { op: "local.get", index: 1 },
    { op: "i64.const", value: 146097n },
    { op: "i64.mul" },
    { op: "i64.sub" },
    { op: "local.set", index: 2 }, // doe
  );

  // yoe = (doe - doe/1460 + doe/36524 - doe/146096) / 365
  body.push(
    { op: "local.get", index: 2 }, // doe
    { op: "local.get", index: 2 },
    { op: "i64.const", value: 1460n },
    { op: "i64.div_s" },
    { op: "i64.sub" },
    { op: "local.get", index: 2 },
    { op: "i64.const", value: 36524n },
    { op: "i64.div_s" },
    { op: "i64.add" },
    { op: "local.get", index: 2 },
    { op: "i64.const", value: 146096n },
    { op: "i64.div_s" },
    { op: "i64.sub" },
    { op: "i64.const", value: 365n },
    { op: "i64.div_s" },
    { op: "local.set", index: 3 }, // yoe
  );

  // y = yoe + era * 400
  body.push(
    { op: "local.get", index: 3 },
    { op: "local.get", index: 1 },
    { op: "i64.const", value: 400n },
    { op: "i64.mul" },
    { op: "i64.add" },
    { op: "local.set", index: 6 }, // y (still March-based)
  );

  // doy = doe - (365*yoe + yoe/4 - yoe/100)
  body.push(
    { op: "local.get", index: 2 }, // doe
    { op: "i64.const", value: 365n },
    { op: "local.get", index: 3 },
    { op: "i64.mul" },
    { op: "local.get", index: 3 },
    { op: "i64.const", value: 4n },
    { op: "i64.div_s" },
    { op: "i64.add" },
    { op: "local.get", index: 3 },
    { op: "i64.const", value: 100n },
    { op: "i64.div_s" },
    { op: "i64.sub" },
    { op: "i64.sub" },
    { op: "local.set", index: 4 }, // doy
  );

  // mp = (5*doy + 2) / 153
  body.push(
    { op: "i64.const", value: 5n },
    { op: "local.get", index: 4 },
    { op: "i64.mul" },
    { op: "i64.const", value: 2n },
    { op: "i64.add" },
    { op: "i64.const", value: 153n },
    { op: "i64.div_s" },
    { op: "local.set", index: 5 }, // mp
  );

  // d = doy - (153*mp + 2)/5 + 1
  body.push(
    { op: "local.get", index: 4 },
    { op: "i64.const", value: 153n },
    { op: "local.get", index: 5 },
    { op: "i64.mul" },
    { op: "i64.const", value: 2n },
    { op: "i64.add" },
    { op: "i64.const", value: 5n },
    { op: "i64.div_s" },
    { op: "i64.sub" },
    { op: "i64.const", value: 1n },
    { op: "i64.add" },
    { op: "local.set", index: 8 }, // d
  );

  // m = mp < 10 ? mp + 3 : mp - 9
  body.push(
    { op: "local.get", index: 5 },
    { op: "i64.const", value: 10n },
    { op: "i64.lt_s" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i64" } },
      then: [{ op: "local.get", index: 5 }, { op: "i64.const", value: 3n }, { op: "i64.add" }],
      else: [{ op: "local.get", index: 5 }, { op: "i64.const", value: 9n }, { op: "i64.sub" }],
    },
    { op: "local.set", index: 7 }, // m (1-12)
  );

  // y += (m <= 2) ? 1 : 0
  body.push(
    { op: "local.get", index: 6 },
    { op: "local.get", index: 7 },
    { op: "i64.const", value: 2n },
    { op: "i64.le_s" },
    { op: "i64.extend_i32_s" },
    { op: "i64.add" },
    { op: "local.set", index: 6 }, // y (adjusted)
  );

  // return y * 10000 + m * 100 + d
  body.push(
    { op: "local.get", index: 6 },
    { op: "i64.const", value: 10000n },
    { op: "i64.mul" },
    { op: "local.get", index: 7 },
    { op: "i64.const", value: 100n },
    { op: "i64.mul" },
    { op: "i64.add" },
    { op: "local.get", index: 8 },
    { op: "i64.add" },
  );

  return {
    locals: [
      // 0: z (param), 1: era, 2: doe, 3: yoe, 4: doy, 5: mp, 6: y, 7: m, 8: d
      { name: "$era", type: { kind: "i64" } },
      { name: "$doe", type: { kind: "i64" } },
      { name: "$yoe", type: { kind: "i64" } },
      { name: "$doy", type: { kind: "i64" } },
      { name: "$mp", type: { kind: "i64" } },
      { name: "$y", type: { kind: "i64" } },
      { name: "$m", type: { kind: "i64" } },
      { name: "$d", type: { kind: "i64" } },
    ],
    body,
  };
}

/** Howard Hinnant days_from_civil on integral year, 1-based month, and day. */
export function buildDateDaysFromCivil(): CalendarDefinition {
  const body: NeutralInstr[] = [];

  // y -= (m <= 2) ? 1 : 0
  body.push(
    { op: "local.get", index: 0 }, // y
    { op: "local.get", index: 1 }, // m
    { op: "i64.const", value: 2n },
    { op: "i64.le_s" },
    { op: "i64.extend_i32_s" },
    { op: "i64.sub" },
    { op: "local.set", index: 0 }, // y adjusted
  );

  // era = (y >= 0 ? y : y - 399) / 400
  body.push(
    { op: "local.get", index: 0 },
    { op: "i64.const", value: 0n },
    { op: "i64.ge_s" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i64" } },
      then: [{ op: "local.get", index: 0 }],
      else: [{ op: "local.get", index: 0 }, { op: "i64.const", value: 399n }, { op: "i64.sub" }],
    },
    { op: "i64.const", value: 400n },
    { op: "i64.div_s" },
    { op: "local.set", index: 3 }, // era
  );

  // yoe = y - era * 400
  body.push(
    { op: "local.get", index: 0 },
    { op: "local.get", index: 3 },
    { op: "i64.const", value: 400n },
    { op: "i64.mul" },
    { op: "i64.sub" },
    { op: "local.set", index: 4 }, // yoe
  );

  // doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1
  body.push(
    { op: "i64.const", value: 153n },
    { op: "local.get", index: 1 }, // m
    { op: "i64.const", value: 2n },
    { op: "i64.gt_s" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i64" } },
      then: [{ op: "local.get", index: 1 }, { op: "i64.const", value: 3n }, { op: "i64.sub" }],
      else: [{ op: "local.get", index: 1 }, { op: "i64.const", value: 9n }, { op: "i64.add" }],
    },
    { op: "i64.mul" },
    { op: "i64.const", value: 2n },
    { op: "i64.add" },
    { op: "i64.const", value: 5n },
    { op: "i64.div_s" },
    { op: "local.get", index: 2 }, // d
    { op: "i64.add" },
    { op: "i64.const", value: 1n },
    { op: "i64.sub" },
    { op: "local.set", index: 5 }, // doy
  );

  // doe = yoe * 365 + yoe/4 - yoe/100 + doy
  body.push(
    { op: "local.get", index: 4 }, // yoe
    { op: "i64.const", value: 365n },
    { op: "i64.mul" },
    { op: "local.get", index: 4 },
    { op: "i64.const", value: 4n },
    { op: "i64.div_s" },
    { op: "i64.add" },
    { op: "local.get", index: 4 },
    { op: "i64.const", value: 100n },
    { op: "i64.div_s" },
    { op: "i64.sub" },
    { op: "local.get", index: 5 },
    { op: "i64.add" },
    { op: "local.set", index: 6 }, // doe
  );

  // return era * 146097 + doe - 719468
  body.push(
    { op: "local.get", index: 3 }, // era
    { op: "i64.const", value: 146097n },
    { op: "i64.mul" },
    { op: "local.get", index: 6 }, // doe
    { op: "i64.add" },
    { op: "i64.const", value: 719468n },
    { op: "i64.sub" },
  );

  return {
    locals: [
      // 3: era, 4: yoe, 5: doy, 6: doe
      { name: "$era", type: { kind: "i64" } },
      { name: "$yoe", type: { kind: "i64" } },
      { name: "$doy", type: { kind: "i64" } },
      { name: "$doe", type: { kind: "i64" } },
    ],
    body,
  };
}

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const f64 = (value: number): PlainInstr => ({ op: "f64.const", value });
const i64 = (value: bigint): PlainInstr => ({ op: "i64.const", value });

/**
 * MakeDay, MakeTime, MakeDate and TimeClip over seven already coerced values (params 0 to 6). Param 7: whether the
 * years 0 to 99 count from 1900 (MakeFullYear), as in `Date.UTC` and Annex B's `setYear` but in no other setter.
 */
export function buildDateUTC(daysFromCivil: FuncHandle): CalendarDefinition {
  const mapsShortYear = 7,
    year = 8,
    month = 9,
    remainder = 10,
    normalizedYear = 11,
    combined = 12,
    clipped = 13;
  const reject = (test: NeutralInstr[]): NeutralInstr[] => [
    ...test,
    { op: "if", blockType: { kind: "empty" }, then: [f64(NaN), { op: "return" }] },
  ];
  const part = (index: number, scale: number): NeutralInstr[] => [
    get(index),
    { op: "f64.trunc" },
    f64(scale),
    { op: "f64.mul" },
  ];
  const time = [
    ...part(3, 3600000),
    ...part(4, 60000),
    { op: "f64.add" } as NeutralInstr,
    ...part(5, 1000),
    { op: "f64.add" } as NeutralInstr,
    get(6),
    { op: "f64.trunc" } as NeutralInstr,
    { op: "f64.add" } as NeutralInstr,
  ];
  return {
    locals: [
      { name: "year", type: { kind: "f64" } },
      { name: "month", type: { kind: "i64" } },
      { name: "remainder", type: { kind: "i64" } },
      { name: "normalizedYear", type: { kind: "f64" } },
      { name: "combined", type: { kind: "f64" } },
      { name: "clipped", type: { kind: "i64" } },
    ],
    body: [
      ...Array.from({ length: 7 }, (_, index) =>
        reject([get(index), { op: "f64.abs" }, f64(Number.MAX_VALUE), { op: "f64.le" }, { op: "i32.eqz" }]),
      ).flat(),
      get(0),
      { op: "f64.trunc" },
      set(year),
      get(year),
      f64(0),
      { op: "f64.ge" },
      get(year),
      f64(99),
      { op: "f64.le" },
      { op: "i32.and" },
      get(mapsShortYear),
      { op: "i32.and" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [get(year), f64(1900), { op: "f64.add" }, set(year)],
      },
      // Month normalization needs the exact integer remainder, including negative months.
      ...reject([get(1), { op: "f64.abs" }, f64(2 ** 63), { op: "f64.ge" }]),
      get(1),
      { op: "i64.trunc_f64_s" },
      set(month),
      get(month),
      i64(12n),
      { op: "i64.rem_s" },
      set(remainder),
      get(year),
      get(month),
      i64(12n),
      { op: "i64.div_s" },
      get(remainder),
      i64(0n),
      { op: "i64.lt_s" },
      { op: "i64.extend_i32_s" },
      { op: "i64.sub" },
      { op: "f64.convert_i64_s" },
      { op: "f64.add" },
      set(normalizedYear),
      // Within this bound the first day of the balanced month is exactly representable as a Number.
      ...reject([get(normalizedYear), { op: "f64.abs" }, f64(2 ** 44), { op: "f64.gt" }]),
      get(normalizedYear),
      { op: "i64.trunc_f64_s" },
      get(remainder),
      i64(12n),
      { op: "i64.add" },
      get(remainder),
      get(remainder),
      i64(0n),
      { op: "i64.lt_s" },
      { op: "select" },
      i64(1n),
      { op: "i64.add" },
      i64(1n),
      { op: "call", funcIdx: daysFromCivil },
      { op: "f64.convert_i64_s" },
      get(2),
      { op: "f64.trunc" },
      { op: "f64.add" },
      f64(1),
      { op: "f64.sub" },
      f64(86400000),
      { op: "f64.mul" },
      ...time,
      { op: "f64.add" },
      ...dateTimeClip(combined),
      set(clipped),
      ...dateTimeValue(clipped),
    ],
  };
}
