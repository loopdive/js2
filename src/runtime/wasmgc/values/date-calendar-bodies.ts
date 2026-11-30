// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";
import { dateTimeClip, dateTimeValue } from "./date-time-clip.js";

interface CalendarDefinition {
  readonly locals: LocalDef[];
  readonly body: Instr[];
}

/** Howard Hinnant days_from_civil on integral year, 1-based month, and day. */
export function buildDateDaysFromCivil(): CalendarDefinition {
  const body: Instr[] = [];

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

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const f64 = (value: number): Instr => ({ op: "f64.const", value });
const i64 = (value: bigint): Instr => ({ op: "i64.const", value });

/** MakeDay, MakeTime, MakeDate and TimeClip over seven already coerced values. */
export function buildDateUTC(daysFromCivil: FuncHandle): CalendarDefinition {
  const year = 7,
    month = 8,
    remainder = 9,
    normalizedYear = 10,
    combined = 11,
    clipped = 12;
  const reject = (test: Instr[]): Instr[] => [
    ...test,
    { op: "if", blockType: { kind: "empty" }, then: [f64(NaN), { op: "return" }] },
  ];
  const part = (index: number, scale: number): Instr[] => [
    get(index),
    { op: "f64.trunc" },
    f64(scale),
    { op: "f64.mul" },
  ];
  const time = [
    ...part(3, 3600000),
    ...part(4, 60000),
    { op: "f64.add" } as Instr,
    ...part(5, 1000),
    { op: "f64.add" } as Instr,
    get(6),
    { op: "f64.trunc" } as Instr,
    { op: "f64.add" } as Instr,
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
