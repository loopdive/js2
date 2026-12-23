// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the namespace object Temporal, with the types that exist so far, and the method on Date.
import { Duration } from "./duration.js";
import { Instant } from "./instant.js";
import { TO_STRING_TAG, datePrototype, defineProperty } from "./intrinsics.js";
import { LegacyDate } from "./legacy-date.js";
import { nowFunctions } from "./now.js";
import { PlainDate } from "./plain-date.js";
import { PlainDateTime } from "./plain-date-time.js";
import { PlainMonthDay } from "./plain-month-day.js";
import { PlainTime } from "./plain-time.js";
import { PlainYearMonth } from "./plain-year-month.js";
import { ZonedDateTime } from "./zoned-date-time.js";

/** @@toStringTag of a prototype or of the namespace object. */
function defineToStringTag(target: object, tag: string): void {
  defineProperty(target, TO_STRING_TAG, { value: tag, configurable: true });
}

/** A property as the specification gives it to every function and object of a namespace: it is not enumerable. */
function defineMember(target: object, name: string, value: unknown): void {
  defineProperty(target, name, { value, writable: true, configurable: true });
}

export const Temporal: object = {};

function defineType(name: string, type: { readonly prototype: object }): void {
  defineToStringTag(type.prototype, `Temporal.${name}`);
  defineMember(Temporal, name, type);
}

defineToStringTag(Temporal, "Temporal");
defineType("Duration", Duration);
defineType("Instant", Instant);
defineType("PlainDate", PlainDate);
defineType("PlainDateTime", PlainDateTime);
defineType("PlainMonthDay", PlainMonthDay);
defineType("PlainTime", PlainTime);
defineType("PlainYearMonth", PlainYearMonth);
defineType("ZonedDateTime", ZonedDateTime);

const temporalNow: object = {};
defineToStringTag(temporalNow, "Temporal.Now");
defineMember(temporalNow, "timeZoneId", nowFunctions.timeZoneId);
defineMember(temporalNow, "instant", nowFunctions.instant);
defineMember(temporalNow, "plainDateTimeISO", nowFunctions.plainDateTimeISO);
defineMember(temporalNow, "zonedDateTimeISO", nowFunctions.zonedDateTimeISO);
defineMember(temporalNow, "plainDateISO", nowFunctions.plainDateISO);
defineMember(temporalNow, "plainTimeISO", nowFunctions.plainTimeISO);
defineMember(Temporal, "Now", temporalNow);

defineMember(datePrototype, "toTemporalInstant", LegacyDate.prototype.toTemporalInstant);
