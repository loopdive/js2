// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the internal slots of the Temporal types. A map per type is both the brand (RequireInternalSlot) and the
// storage: an object has the slots exactly when it is a key.
import type { DurationRecord } from "./duration-record.js";
import type { EpochNanoseconds } from "./epoch.js";
import { createSlotMap } from "../shared/intrinsics.js";
import type { ISODate } from "./iso-calendar.js";
import type { TimeRecord } from "./time-record.js";

export interface PlainDateSlots {
  readonly isoDate: ISODate;
  readonly calendar: string;
}

export interface PlainDateTimeSlots extends PlainDateSlots {
  readonly time: TimeRecord;
}

export interface ZonedDateTimeSlots {
  readonly epochNanoseconds: EpochNanoseconds;
  readonly timeZone: string;
  readonly calendar: string;
}

export const durationSlots = createSlotMap<DurationRecord>();
export const instantSlots = createSlotMap<EpochNanoseconds>();
export const plainDateSlots = createSlotMap<PlainDateSlots>();
export const plainYearMonthSlots = createSlotMap<PlainDateSlots>();
export const plainMonthDaySlots = createSlotMap<PlainDateSlots>();
export const plainTimeSlots = createSlotMap<TimeRecord>();
export const plainDateTimeSlots = createSlotMap<PlainDateTimeSlots>();
export const zonedDateTimeSlots = createSlotMap<ZonedDateTimeSlots>();
