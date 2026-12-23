// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8579 — a program that calls every public function and getter of the Temporal library with many arguments, most of them wrong.
// It takes the library of another realm and only looks for what the calls touch, not at their answers.

const DATE_TEXTS =
  "2024-02-29 2024-02-29T12:30:45.123456789+01:00[+01:00][u-ca=iso8601] 2024-02-29T00:00[UTC] 20240229t123045,5z[utc][U-CA=x] " +
  "02-29 --02-29 2024-02 +002024-02 -000000-02 T0930,5 09:30:60 2024-02-29[!u-ca=iso8601][u-ca=gregory] 2024-02-29[foo=bar] " +
  "2024-02-29[!foo=bar] 2024-02-29[=";
const OTHER_TEXTS =
  "x hour months UTC etc/gmt +0530 +05:30:15 \u22121 iso8601 GREGORY P1Y2M3W4DT5H6M7.000000008S -pt1.5h P PT PT1,5M3S";
const TEXTS = ["", ...DATE_TEXTS.split(" "), ...OTHER_TEXTS.split(" ")];

const DATE = { year: 2023, month: 5, monthCode: "M05", day: 31 };
const TIME = { hour: 3, minute: 4, second: 5, millisecond: 6, microsecond: 7, nanosecond: 8 };
const TIME_UNITS = { hours: 5, minutes: 6, seconds: 7, milliseconds: 8, microseconds: 9, nanoseconds: 10 };

const BAGS = [
  {},
  [],
  () => {},
  new Date(0),
  Object(5),
  { [Symbol.toPrimitive]: 5 },
  { [Symbol.toPrimitive]: () => ({}) },
  { [Symbol.toPrimitive]: () => "2020-05-05" },
  { month: 3 },
  { year: 2021 },
  { day: 31 },
  { day: -1, month: 1 },
  { day: 30, monthCode: "M02" },
  { offset: 5 },
  { timeZone: "UTC" },
  { calendar: "x" },
  { ...DATE, day: 32, hour: 25 },
  { ...DATE, ...TIME, offset: "+00:00" },
  { ...DATE, ...TIME, offset: "+00:00", timeZone: "UTC", calendar: "iso8601" },
  { ...DATE, ...TIME, offset: "+01:00", timeZone: "UTC" },
  ...["M05L", "M00", "M1", "M13", "M02"].map((monthCode) => ({ year: 2020, month: 3, monthCode, day: 1 })),
  { years: 1, months: 2, weeks: 3, days: 4, ...TIME_UNITS },
  { hours: 5, minutes: -1 },
  { hours: 5.5 },
  { hours: -5, nanoseconds: -1 },
  { years: 2 ** 32 },
  { days: 1e15 },
];

const OPTIONS = [
  undefined,
  "day",
  {
    calendarName: "always",
    direction: "next",
    disambiguation: "later",
    fractionalSecondDigits: 3,
    largestUnit: "day",
    offset: "use",
    overflow: "reject",
    plainTime: "10:00",
    relativeTo: "2024-01-31",
    roundingIncrement: 2,
    roundingMode: "ceil",
    smallestUnit: "hours",
    timeZone: "UTC",
    timeZoneName: "never",
    unit: "day",
  },
  {
    calendarName: "critical",
    fractionalSecondDigits: "auto",
    largestUnit: "auto",
    offset: "prefer",
    relativeTo: { ...DATE, timeZone: "UTC" },
    roundingMode: "halfEven",
    smallestUnit: "month",
    unit: "months",
  },
  { fractionalSecondDigits: 10, overflow: "", roundingMode: "Ceil", smallestUnit: "s", unit: "eras" },
];

/** The answer of `action`, or undefined where it throws. */
function attempt<T>(action: () => T): T | undefined {
  try {
    return action();
  } catch {
    return undefined;
  }
}

/** The functions that `owner` has or that its getters return for `receiver`. Asking for them runs the getters. */
function functionsOf(owner: object, receiver: object): Function[] {
  const values = Reflect.ownKeys(owner).map((key) => attempt(() => Reflect.get(owner, key, receiver)));
  return values.filter((value) => typeof value === "function");
}

export function callEverything(Temporal: any, { Date: { prototype: dates } }: typeof globalThis): void {
  const names = Object.getOwnPropertyNames(Temporal).filter((name) => name !== "Now");
  const types: any[] = names.map((name) => Temporal[name]);
  const objects = types.flatMap((type) => TEXTS.flatMap((text) => attempt(() => type.from(text)) ?? []));
  objects.push(new Temporal.PlainDate(2020, 1, 1, "gregory"), new Temporal.Duration());
  const ARGUMENTS = [undefined, null, true, 5, -1.5, NaN, Infinity, 7n, Symbol(), ...TEXTS, ...BAGS, ...objects];
  const call = (target: Function, receiver: object) => {
    for (const first of ARGUMENTS) {
      for (const second of OPTIONS) attempt(() => Reflect.apply(target, receiver, [first, second]));
    }
  };
  for (const date of ARGUMENTS) attempt(() => Reflect.apply(dates.toTemporalInstant, date, []));
  for (const target of functionsOf(Temporal.Now, Temporal.Now)) call(target, Temporal.Now);
  for (const type of types) {
    for (const target of functionsOf(type, type)) call(target, type);
    for (const receiver of [...objects.filter((object) => object instanceof type), {}]) {
      for (const target of functionsOf(type.prototype, receiver)) call(target, receiver);
    }
    for (const last of ARGUMENTS) {
      for (const first of [[], [1], [1n], [1, 1], [1n, "UTC"], [1, 1, 1]]) attempt(() => new type(...first, last));
    }
  }
}
