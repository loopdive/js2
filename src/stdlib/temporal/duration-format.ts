// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8516 — formatting a duration as an ISO 8601 string.
import { type DurationRecord, defaultTemporalLargestUnit, durationSign } from "./duration-record.js";
import { AUTO_PRECISION, type SecondsPrecision, formatFractionalSeconds } from "./iso-format.js";
import { abs } from "../shared/mathematical.js";
import { timeDurationOfSeconds } from "./time-duration.js";
import { largerOfTwoTemporalUnits } from "./units.js";

/** A component with its designator, and nothing for 0. */
function formatComponent(value: number, designator: string): string {
  return value === 0 ? "" : abs(value) + designator;
}

/** The seconds with their fraction, or nothing if they are 0 and neither the precision nor the duration asks for them. */
function formatSeconds(duration: DurationRecord, precision: SecondsPrecision): string {
  const { seconds, nanoseconds } = timeDurationOfSeconds(duration);
  const isSmall = largerOfTwoTemporalUnits(defaultTemporalLargestUnit(duration), "second") === "second";
  if (seconds === 0 && nanoseconds === 0 && !isSmall && precision === AUTO_PRECISION) return "";
  return abs(seconds) + formatFractionalSeconds(abs(nanoseconds), precision) + "S";
}

/** TemporalDurationToString. */
export function temporalDurationToString(duration: DurationRecord, precision: SecondsPrecision): string {
  const date =
    formatComponent(duration.years, "Y") +
    formatComponent(duration.months, "M") +
    formatComponent(duration.weeks, "W") +
    formatComponent(duration.days, "D");
  const time =
    formatComponent(duration.hours, "H") + formatComponent(duration.minutes, "M") + formatSeconds(duration, precision);
  return (durationSign(duration) < 0 ? "-P" : "P") + date + (time === "" ? "" : "T" + time);
}
