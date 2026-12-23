// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8592 — ToTemporalYearMonth and ToTemporalMonthDay, whose steps are the same but for the operations of their type.
import { type DateFields, type FieldName, isoDateToFields, prepareCalendarFields } from "./calendar-fields.js";
import { getTemporalCalendarIdentifierWithISODefault, toAnnotatedCalendar } from "./calendar-id.js";
import { getOptionsObject, isObject } from "../shared/get-option.js";
import { type SlotMap, getSlots, typeError } from "../shared/intrinsics.js";
import type { ISODate } from "./iso-calendar.js";
import type { ParsedDate } from "./iso-parse.js";
import { type Overflow, getTemporalOverflowOption } from "./options.js";
import type { PlainDateSlots } from "./slots.js";

/** What differs between the types of a partial date. */
export interface PartialDateType {
  readonly slots: SlotMap<PlainDateSlots>;
  readonly fieldNames: readonly FieldName[];
  readonly parse: (text: string) => ParsedDate;
  readonly fromFields: (calendar: string, fields: DateFields, overflow: Overflow) => ISODate;
}

/** The conversion, up to the creation of the object. The options are read even where no overflow is possible. */
export function toPartialDate(type: PartialDateType, item: unknown, options: unknown): PlainDateSlots {
  if (!isObject(item)) {
    if (typeof item !== "string") throw typeError("expected an object or a string");
    const { date, annotations } = type.parse(item);
    const calendar = toAnnotatedCalendar(annotations.calendar);
    getTemporalOverflowOption(getOptionsObject(options));
    return { isoDate: type.fromFields(calendar, isoDateToFields(date), "constrain"), calendar };
  }
  const slots = getSlots(type.slots, item);
  if (slots !== undefined) {
    getTemporalOverflowOption(getOptionsObject(options));
    return slots;
  }
  const calendar = getTemporalCalendarIdentifierWithISODefault(item);
  const fields = prepareCalendarFields(item, type.fieldNames);
  const overflow = getTemporalOverflowOption(getOptionsObject(options));
  return { isoDate: type.fromFields(calendar, fields, overflow), calendar };
}
