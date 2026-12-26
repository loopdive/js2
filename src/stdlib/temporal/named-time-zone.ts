// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9527 — the time zones with a name: their identifiers, their offsets and the times at which an offset changes. All of it
// counts in whole seconds, as the IANA database does.
import { toLowercase } from "../shared/ascii.js";
import { append, positionOf, rangeError, sliceText } from "../shared/intrinsics.js";
import { epochDaysToISODate, isoDateToEpochDays, isoDaysInMonth } from "./iso-calendar.js";
import { floor, max, modulo } from "../shared/mathematical.js";
import { lookup } from "../shared/table.js";
import { TIME_ZONE_NAMES, TIME_ZONE_TIMES } from "./time-zone-data.js";
import { SECONDS_PER_DAY } from "./units.js";

/** The day of a yearly change, such as the last Sunday (`week` 5, `weekday` 0) of a month, and its local time. */
interface ClockChange {
  readonly month: number;
  readonly week: number;
  readonly weekday: number;
  readonly seconds: number;
}

/** Summer time that comes every year, for all times after `from`. */
interface YearlyRule {
  readonly from: number;
  readonly standard: number;
  readonly daylight: number;
  readonly begin: ClockChange;
  readonly end: ClockChange;
}

/** The offset before the first change, and then one after each of `changes`. */
interface ZoneTimes {
  readonly changes: readonly number[];
  readonly offsets: readonly number[];
  readonly rule: YearlyRule | undefined;
}

/** The zones that the program has used, the last one first. */
interface UsedZone {
  readonly identifier: string;
  readonly times: ZoneTimes;
  readonly next: UsedZone | undefined;
}
let usedZones: UsedZone | undefined;

function findUsedZone(identifier: string): UsedZone | undefined {
  let used = usedZones;
  while (used !== undefined && used.identifier !== identifier) used = used.next;
  return used;
}

/** The names in lower case, once a program has asked for one. */
let lowercaseNames = "";

/** GetAvailableNamedTimeZoneIdentifier: the name in its own spelling. */
export function getAvailableNamedTimeZoneIdentifier(name: string): string {
  if (name === "UTC" || findUsedZone(name) !== undefined) return name;
  const lowercase = toLowercase(name);
  if (lowercase === "utc") return "UTC";
  if (lowercaseNames === "") lowercaseNames = toLowercase(TIME_ZONE_NAMES);
  const position = positionOf(lowercaseNames, `,${lowercase},`, 0) + 1;
  if (position === 0) throw rangeError(`${name} is not an available time zone`);
  return sliceText(TIME_ZONE_NAMES, position, position + name.length);
}

/** The [[PrimaryIdentifier]] of an available name. */
export function getPrimaryIdentifier(identifier: string): string {
  return lookup(TIME_ZONE_NAMES, identifier);
}

/** A list of numbers separated by commas, read from the front. */
interface NumberReader {
  readonly text: string;
  position: number;
}

function hasNumber(reader: NumberReader): boolean {
  return reader.position < reader.text.length;
}

/** The text up to the next comma. */
function readEntry(reader: NumberReader): string {
  const { text, position } = reader;
  const comma = positionOf(text, ",", position);
  const end = comma < 0 ? text.length : comma;
  reader.position = end + 1;
  return sliceText(text, position, end);
}

function readNumber(reader: NumberReader): number {
  return +readEntry(reader);
}

/** A time span: hours, or seconds where an "s" follows. */
function readSeconds(reader: NumberReader): number {
  const entry = readEntry(reader);
  const last = entry.length - 1;
  return entry[last] === "s" ? +sliceText(entry, 0, last) : +entry * 3600;
}

function readClockChange(reader: NumberReader): ClockChange {
  const month = readNumber(reader);
  const week = readNumber(reader);
  const weekday = readNumber(reader);
  return { month, week, weekday, seconds: readSeconds(reader) };
}

function readRule(text: string): YearlyRule {
  const reader = { text, position: 0 };
  const from = readSeconds(reader);
  const standard = readSeconds(reader);
  const daylight = readSeconds(reader);
  const begin = readClockChange(reader);
  return { from, standard, daylight, begin, end: readClockChange(reader) };
}

function readTimes(text: string): ZoneTimes {
  const bar = positionOf(text, "|", 0);
  const reader = { text: bar < 0 ? text : sliceText(text, 0, bar), position: 0 };
  const changes: number[] = [];
  const offsets: number[] = [];
  append(offsets, readSeconds(reader));
  let change = 0;
  while (hasNumber(reader)) {
    change += readSeconds(reader);
    append(changes, change);
    append(offsets, readSeconds(reader));
  }
  return { changes, offsets, rule: bar < 0 ? undefined : readRule(sliceText(text, bar + 1, text.length)) };
}

function getTimes(identifier: string): ZoneTimes {
  const used = findUsedZone(identifier);
  if (used !== undefined) return used.times;
  const times = readTimes(lookup(TIME_ZONE_TIMES, getPrimaryIdentifier(identifier)));
  usedZones = { identifier, times, next: usedZones };
  return times;
}

/** The number of `changes` up to and including `second`. */
function countChanges(changes: readonly number[], second: number): number {
  let low = 0;
  let high = changes.length;
  while (low < high) {
    const middle = floor((low + high) / 2);
    if (changes[middle]! <= second) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The exact time of a change in `year`, whose local time counts with the offset before it. */
function changeInYear(year: number, change: ClockChange, offsetBefore: number): number {
  const { month, week, weekday, seconds } = change;
  const first = isoDateToEpochDays({ year, month, day: 1 });
  // The epoch was a Thursday.
  const day = modulo(weekday - 4 - first, 7) + (week - 1) * 7;
  const date = first + (day < isoDaysInMonth(year, month) ? day : day - 7);
  return date * SECONDS_PER_DAY + seconds - offsetBefore;
}

interface YearOfRule {
  readonly year: number;
  readonly begin: number;
  readonly end: number;
}

function changesOfYear({ standard, daylight, begin, end }: YearlyRule, year: number): YearOfRule {
  return { year, begin: changeInYear(year, begin, standard), end: changeInYear(year, end, daylight) };
}

/** The changes in the local year of `second`. */
function changesAround(rule: YearlyRule, second: number): YearOfRule {
  return changesOfYear(rule, epochDaysToISODate(floor((second + rule.standard) / SECONDS_PER_DAY)).year);
}

function hasSummerTime(rule: YearlyRule, second: number): boolean {
  const { begin, end } = changesAround(rule, second);
  if (begin < end) return second >= begin && second < end;
  return second >= begin || second < end;
}

/** GetNamedTimeZoneOffsetNanoseconds, in seconds. */
export function getNamedOffset(identifier: string, second: number): number {
  const { changes, offsets, rule } = getTimes(identifier);
  if (rule === undefined || second < rule.from) return offsets[countChanges(changes, second)]!;
  return hasSummerTime(rule, second) ? rule.daylight : rule.standard;
}

/** GetNamedTimeZoneNextTransition: the first change after `second`, or undefined. */
export function getNextChange(identifier: string, second: number): number | undefined {
  const { changes, rule } = getTimes(identifier);
  const count = countChanges(changes, second);
  if (count < changes.length) return changes[count];
  if (rule === undefined) return undefined;
  const start = max(second, rule.from);
  let around = changesAround(rule, start);
  if (start >= max(around.begin, around.end)) around = changesOfYear(rule, around.year + 1);
  const { begin, end } = around;
  if (begin < end) return begin > start ? begin : end;
  return end > start ? end : begin;
}

/** GetNamedTimeZonePreviousTransition: the last change up to and including `second`, or undefined. */
export function getPreviousChange(identifier: string, second: number): number | undefined {
  const { changes, rule } = getTimes(identifier);
  if (rule !== undefined && second > rule.from) {
    let around = changesAround(rule, second);
    if (second < around.begin && second < around.end) around = changesOfYear(rule, around.year - 1);
    const { begin, end } = around;
    const isLater = begin > end ? begin <= second : end > second;
    const change = isLater ? begin : end;
    if (change > rule.from) return change;
  }
  const count = countChanges(changes, second);
  return count === 0 ? undefined : changes[count - 1];
}
