// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — ToTemporalTime: a time of day from any value.
import { areAllAbsent, readField, toIntegerWithTruncation, valueOr } from "./abstract-ops.js";
import { type PropertyBag, getOptionsObject, isObject } from "../shared/get-option.js";
import { getSlots, typeError } from "../shared/intrinsics.js";
import { parseTemporalTimeString } from "./iso-parse.js";
import { getTemporalOverflowOption } from "./options.js";
import { plainDateTimeSlots, plainTimeSlots, zonedDateTimeSlots } from "./slots.js";
import { MIDNIGHT, type TimeRecord, regulateTime } from "./time-record.js";
import { getISODateTimeFor } from "./time-zone.js";

/** The slot [[Time]] of a type that has a time of day, or undefined for any other object. */
function getTimeSlot(item: object): TimeRecord | undefined {
  const dateTime = getSlots(plainDateTimeSlots, item);
  if (dateTime !== undefined) return dateTime.time;
  const zoned = getSlots(zonedDateTimeSlots, item);
  if (zoned !== undefined) return getISODateTimeFor(zoned.timeZone, zoned.epochNanoseconds).time;
  return getSlots(plainTimeSlots, item);
}

/** ToTemporalTimeRecord. `absent` gives the fields that `bag` does not have: midnight for a complete record. */
export function toTemporalTimeRecord(bag: PropertyBag, absent: TimeRecord): TimeRecord {
  const hour = readField(bag, "hour", toIntegerWithTruncation);
  const microsecond = readField(bag, "microsecond", toIntegerWithTruncation);
  const millisecond = readField(bag, "millisecond", toIntegerWithTruncation);
  const minute = readField(bag, "minute", toIntegerWithTruncation);
  const nanosecond = readField(bag, "nanosecond", toIntegerWithTruncation);
  const second = readField(bag, "second", toIntegerWithTruncation);
  if (areAllAbsent([hour, minute, second, millisecond, microsecond, nanosecond])) {
    throw typeError("expected an object with at least one time property");
  }
  return {
    hour: valueOr(hour, absent.hour),
    minute: valueOr(minute, absent.minute),
    second: valueOr(second, absent.second),
    millisecond: valueOr(millisecond, absent.millisecond),
    microsecond: valueOr(microsecond, absent.microsecond),
    nanosecond: valueOr(nanosecond, absent.nanosecond),
  };
}

/** ToTemporalTime, up to the creation of the object. The options are read even where no overflow is possible. */
export function toTemporalTime(item: unknown, options: unknown): TimeRecord {
  if (!isObject(item)) {
    if (typeof item !== "string") throw typeError("expected a time, an object or a string");
    const parsed = parseTemporalTimeString(item);
    getTemporalOverflowOption(getOptionsObject(options));
    return parsed;
  }
  const slot = getTimeSlot(item);
  if (slot !== undefined) {
    getTemporalOverflowOption(getOptionsObject(options));
    return slot;
  }
  const time = toTemporalTimeRecord(item, MIDNIGHT);
  return regulateTime(time, getTemporalOverflowOption(getOptionsObject(options)));
}

/** ToTimeRecordOrMidnight. */
export function toTimeRecordOrMidnight(item: unknown): TimeRecord {
  return item === undefined ? MIDNIGHT : toTemporalTime(item, undefined);
}
