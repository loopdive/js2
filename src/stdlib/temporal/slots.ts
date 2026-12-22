// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the internal slots of the Temporal types. A WeakMap per type is both the brand (RequireInternalSlot) and the
// storage: an object has the slots exactly when it is a key.
import type { DurationRecord } from "./duration-record.js";
import type { EpochNanoseconds } from "./epoch.js";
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

export const durationSlots = new WeakMap<object, DurationRecord>();
export const instantSlots = new WeakMap<object, EpochNanoseconds>();
export const plainDateSlots = new WeakMap<object, PlainDateSlots>();
export const plainYearMonthSlots = new WeakMap<object, PlainDateSlots>();
export const plainMonthDaySlots = new WeakMap<object, PlainDateSlots>();
export const plainTimeSlots = new WeakMap<object, TimeRecord>();
export const plainDateTimeSlots = new WeakMap<object, PlainDateTimeSlots>();
export const zonedDateTimeSlots = new WeakMap<object, ZonedDateTimeSlots>();
