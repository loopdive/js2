// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The realm's `js.object.date-component(time, component)`: one field of a time value (ECMA-262 §21.4.1.3-14), the
 * component a position in `DATE_COMPONENTS`. Local time is UTC, as for every native Date (`date-parse-native.ts`):
 * no realm holds a time-zone capability, so LocalTime is the identity and the offset is 0.
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { DATE_COMPONENTS, type DateComponent } from "../../../shared/contracts/date-components.js";
import { emitPackedMmdd, emitPackedYear } from "./date-calendar-bodies.js";

const MS_PER_DAY = 86_400_000n;
const [TIME, COMPONENT, MS, DAYS, PACKED, YEAR] = [0, 1, 2, 3, 4, 5];

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const i64 = (value: bigint): PlainInstr => ({ op: "i64.const", value });

/** The civil date of the time's day, packed (`buildDateCivilFromDays`). */
const civil = (civilFromDays: FuncHandle): NeutralInstr[] => [get(DAYS), { op: "call", funcIdx: civilFromDays }];

/** The month (1-12) and day (1-31) of the civil date, packed `month * 100 + day`. */
function monthDay(civilFromDays: FuncHandle): NeutralInstr[] {
  const out = civil(civilFromDays);
  emitPackedMmdd(out, PACKED, YEAR);
  return out;
}

/** `(ms / unit) % modulus` of the time within its day. */
const ofDay = (unit: bigint, modulus?: bigint): NeutralInstr[] => [
  get(MS),
  i64(unit),
  { op: "i64.div_s" },
  ...(modulus === undefined ? [] : [i64(modulus), { op: "i64.rem_s" } as NeutralInstr]),
];

/** Each component's i64 value, over the time's day number in DAYS and its time within the day in MS. */
function componentValue(component: DateComponent, civilFromDays: FuncHandle): NeutralInstr[] {
  switch (component) {
    case "year": {
      const out = civil(civilFromDays);
      emitPackedYear(out, PACKED);
      return out;
    }
    case "month":
      return [...monthDay(civilFromDays), i64(100n), { op: "i64.div_s" }, i64(1n), { op: "i64.sub" }];
    case "date":
      return [...monthDay(civilFromDays), i64(100n), { op: "i64.rem_s" }];
    case "hours":
      return ofDay(3_600_000n);
    case "minutes":
      return ofDay(60_000n, 60n);
    case "seconds":
      return ofDay(1000n, 60n);
    case "milliseconds":
      return ofDay(1n, 1000n);
    // WeekDay: (Day(t) + 4) modulo 7, where Day(t) % 7 lies in [-6, 6].
    case "day":
      return [get(DAYS), i64(7n), { op: "i64.rem_s" }, i64(11n), { op: "i64.add" }, i64(7n), { op: "i64.rem_s" }];
    case "timezoneOffset":
      return [i64(0n)];
  }
}

export function buildDateComponent(civilFromDays: FuncHandle): {
  readonly locals: LocalDef[];
  readonly body: NeutralInstr[];
} {
  return {
    locals: [
      { name: "ms", type: { kind: "i64" } },
      { name: "days", type: { kind: "i64" } },
      { name: "packed", type: { kind: "i64" } },
      { name: "year", type: { kind: "i64" } },
    ],
    body: [
      get(TIME),
      get(TIME),
      { op: "f64.ne" },
      { op: "if", blockType: { kind: "empty" }, then: [{ op: "f64.const", value: NaN }, { op: "return" }] },
      // Day(t) is floor(t / msPerDay); a valid time value is an integral Number within TimeClip's range.
      get(TIME),
      { op: "i64.trunc_f64_s" },
      set(MS),
      get(MS),
      get(MS),
      i64(0n),
      { op: "i64.lt_s" },
      { op: "i64.extend_i32_u" },
      i64(MS_PER_DAY - 1n),
      { op: "i64.mul" },
      { op: "i64.sub" },
      i64(MS_PER_DAY),
      { op: "i64.div_s" },
      set(DAYS),
      // TimeWithinDay(t), in [0, msPerDay).
      get(MS),
      get(DAYS),
      i64(MS_PER_DAY),
      { op: "i64.mul" },
      { op: "i64.sub" },
      set(MS),
      ...DATE_COMPONENTS.flatMap((component, index): NeutralInstr[] => [
        get(COMPONENT),
        { op: "i32.const", value: index },
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [...componentValue(component, civilFromDays), { op: "f64.convert_i64_s" }, { op: "return" }],
        },
      ]),
      { op: "unreachable" },
    ],
  };
}
