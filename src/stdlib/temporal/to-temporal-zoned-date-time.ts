// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8527 — ToTemporalZonedDateTime, and the step on the offset of a string that the option relativeTo shares.
import { valueOr } from "./abstract-ops.js";
import { ZONED_DATE_TIME_FIELDS, interpretTemporalDateTimeFields, prepareCalendarFields } from "./calendar-fields.js";
import { getTemporalCalendarIdentifierWithISODefault, toAnnotatedCalendar } from "./calendar-id.js";
import { type EpochNanoseconds, getOffsetEpochNanoseconds } from "./epoch.js";
import { getOptionsObject, isObject } from "../shared/get-option.js";
import { getSlots, rangeError, typeError } from "../shared/intrinsics.js";
import { type ParsedDate, UTC_DESIGNATOR, parseTemporalDateTimeString } from "./iso-parse.js";
import { parseDateTimeUTCOffset } from "./iso-time-parse.js";
import {
  type OffsetOption,
  getTemporalDisambiguationOption,
  getTemporalOffsetOption,
  getTemporalOverflowOption,
} from "./options.js";
import { type ZonedDateTimeSlots, zonedDateTimeSlots } from "./slots.js";
import { MIDNIGHT } from "./time-record.js";
import { type OffsetRules, interpretISODateTimeOffset, toTemporalTimeZoneIdentifier } from "./time-zone.js";

/** The exact time that a parsed string names in `timeZone`. The designator of UTC counts whatever the option says. */
export function interpretParsedOffset(parsed: ParsedDate, timeZone: string, rules: OffsetRules): EpochNanoseconds {
  const { date, time, offset } = parsed;
  if (offset === UTC_DESIGNATOR) return getOffsetEpochNanoseconds(date, valueOr(time, MIDNIGHT), 0);
  const offsetNanoseconds = offset === "" ? undefined : parseDateTimeUTCOffset(offset);
  const isToTheMinute = offset.length <= "+00:00".length;
  return interpretISODateTimeOffset(date, { time, offsetNanoseconds, isToTheMinute }, timeZone, rules);
}

/** The options that ZonedDateTime.from and with read, in the order of their names. */
export function getZonedDateTimeOptions(options: unknown, offsetFallback: OffsetOption) {
  const resolved = getOptionsObject(options);
  const disambiguation = getTemporalDisambiguationOption(resolved);
  const offsetOption = getTemporalOffsetOption(resolved, offsetFallback);
  return { disambiguation, offsetOption, overflow: getTemporalOverflowOption(resolved) };
}

/** ToTemporalZonedDateTime, up to the creation of the object. */
export function toTemporalZonedDateTime(item: unknown, options: unknown): ZonedDateTimeSlots {
  if (!isObject(item)) {
    if (typeof item !== "string") throw typeError("expected a zoned date-time, an object or a string");
    const parsed = parseTemporalDateTimeString(item, true);
    if (parsed.annotations.timeZone === "") throw rangeError(`${item} has no time zone annotation`);
    const timeZone = toTemporalTimeZoneIdentifier(parsed.annotations.timeZone);
    const calendar = toAnnotatedCalendar(parsed.annotations.calendar);
    const rules = getZonedDateTimeOptions(options, "reject");
    return { epochNanoseconds: interpretParsedOffset(parsed, timeZone, rules), timeZone, calendar };
  }
  const slots = getSlots(zonedDateTimeSlots, item);
  if (slots !== undefined) {
    getZonedDateTimeOptions(options, "reject");
    return slots;
  }
  const calendar = getTemporalCalendarIdentifierWithISODefault(item);
  const fields = prepareCalendarFields(calendar, item, ZONED_DATE_TIME_FIELDS, "timeZone");
  const rules = getZonedDateTimeOptions(options, "reject");
  const { isoDate, time } = interpretTemporalDateTimeFields(calendar, fields, rules.overflow);
  const timeZone = fields.timeZone as string;
  const clock = { time, offsetNanoseconds: fields.offset, isToTheMinute: false };
  const epochNanoseconds = interpretISODateTimeOffset(isoDate, clock, timeZone, rules);
  return { epochNanoseconds, timeZone, calendar };
}
