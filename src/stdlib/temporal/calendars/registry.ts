// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9515 — the calendars by their identifiers, without iso8601, which has modules of its own.
import type { CalendarSystem } from "./calendar-system.js";
import {
  BUDDHIST_ERAS,
  COPTIC_ERAS,
  ETHIOAA_ERAS,
  ETHIOPIC_ERAS,
  type Eras,
  GREGORIAN_ERAS,
  HEBREW_ERAS,
  INDIAN_ERAS,
  ISLAMIC_ERAS,
  JAPANESE_ERAS,
  NO_ERAS,
  PERSIAN_ERAS,
  ROC_ERAS,
} from "./eras.js";
import { hebrewSystem } from "./hebrew-calendar.js";
import { islamicCivilSystem, islamicTabularSystem, islamicUmalquraSystem } from "./islamic-calendars.js";
import { chineseSystem, koreanSystem } from "./lunisolar-calendars.js";
import { createCopticSystem, createGregorianSystem, indianSystem, persianSystem } from "./solar-calendars.js";

export interface Calendar {
  readonly identifier: string;
  readonly system: CalendarSystem;
  readonly eras: Eras;
}

const gregorianSystem = createGregorianSystem(0);
/** The year 1 begins on 0284-08-29 in Egypt, and in Ethiopia on 0008-08-27 or, in the older count, -5492-07-17. */
const copticSystem = createCopticSystem(-615558);
const ethiopicSystem = createCopticSystem(-716367);
const ethioaaSystem = createCopticSystem(-2725242);

/** All of them, for Intl.DateTimeFormat too. */
export const CALENDARS: readonly Calendar[] = [
  { identifier: "gregory", system: gregorianSystem, eras: GREGORIAN_ERAS },
  { identifier: "japanese", system: gregorianSystem, eras: JAPANESE_ERAS },
  { identifier: "buddhist", system: createGregorianSystem(-543), eras: BUDDHIST_ERAS },
  { identifier: "roc", system: createGregorianSystem(1911), eras: ROC_ERAS },
  { identifier: "chinese", system: chineseSystem, eras: NO_ERAS },
  { identifier: "dangi", system: koreanSystem, eras: NO_ERAS },
  { identifier: "hebrew", system: hebrewSystem, eras: HEBREW_ERAS },
  { identifier: "islamic-umalqura", system: islamicUmalquraSystem, eras: ISLAMIC_ERAS },
  { identifier: "islamic-civil", system: islamicCivilSystem, eras: ISLAMIC_ERAS },
  { identifier: "islamic-tbla", system: islamicTabularSystem, eras: ISLAMIC_ERAS },
  { identifier: "persian", system: persianSystem, eras: PERSIAN_ERAS },
  { identifier: "indian", system: indianSystem, eras: INDIAN_ERAS },
  { identifier: "coptic", system: copticSystem, eras: COPTIC_ERAS },
  { identifier: "ethiopic", system: ethiopicSystem, eras: ETHIOPIC_ERAS },
  { identifier: "ethioaa", system: ethioaaSystem, eras: ETHIOAA_ERAS },
];

/** The calendar with a canonical identifier, or undefined for iso8601 and for what is no calendar. */
export function findCalendar(identifier: string): Calendar | undefined {
  // Nearly every date is in this calendar, and each of its getters asks here.
  if (identifier === "iso8601") return undefined;
  for (let index = 0; index < CALENDARS.length; index++) {
    if (CALENDARS[index]!.identifier === identifier) return CALENDARS[index];
  }
  return undefined;
}
