// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";

/** The last time value of a Date, in milliseconds (§21.4.1.1). */
export const TIME_CLIP_LIMIT = 8.64e15;
export const INVALID_DATE_TIME = -(1n << 63n);

const get = (index: number): PlainInstr => ({ op: "local.get", index });

export function dateTimeIsInvalid(time: number, firstRead: NeutralInstr = get(time)): NeutralInstr[] {
  return [
    firstRead,
    get(time),
    { op: "f64.ne" },
    get(time),
    { op: "f64.abs" },
    { op: "f64.const", value: TIME_CLIP_LIMIT },
    { op: "f64.gt" },
    { op: "i32.or" },
  ];
}

const truncatedDateTime = (time: number): NeutralInstr[] => [get(time), { op: "i64.trunc_sat_f64_s" }];
const invalidDateTime = (): PlainInstr => ({ op: "i64.const", value: INVALID_DATE_TIME });

/** Consume an f64 and leave the clipped signed millisecond slot value. */
export function dateTimeClip(time: number): NeutralInstr[] {
  return [
    ...dateTimeIsInvalid(time, { op: "local.tee", index: time }),
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i64" } },
      then: [invalidDateTime()],
      else: truncatedDateTime(time),
    },
  ];
}

/** Store TimeClip's result and leave its observable Number value. */
export function storeDateTimeClip(
  dateTypeIdx: number,
  receiver: number,
  time: number,
  clipped: number,
  fieldIdx = 0,
): NeutralInstr[] {
  const store: NeutralInstr = { op: "record.set", type: dateTypeIdx, field: fieldIdx };
  return [
    ...dateTimeIsInvalid(time),
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "f64" } },
      then: [get(receiver), invalidDateTime(), store, { op: "f64.const", value: NaN }],
      else: [
        get(receiver),
        ...truncatedDateTime(time),
        { op: "local.tee", index: clipped },
        store,
        get(clipped),
        { op: "f64.convert_i64_s" },
      ],
    },
  ];
}

/** Decode the private integer slot as an ECMAScript Number. */
export function dateTimeValue(clipped: number): NeutralInstr[] {
  return [
    get(clipped),
    { op: "i64.const", value: INVALID_DATE_TIME },
    { op: "i64.eq" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "f64" } },
      then: [{ op: "f64.const", value: NaN }],
      else: [get(clipped), { op: "f64.convert_i64_s" }],
    },
  ];
}
