// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9527 — the time zones of Temporal with a name: their offsets, the wall-clock times that a change of the clock skips or
// repeats, and a program that changed the prototypes.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { Duration } from "../src/stdlib/temporal/duration.js";
import { Instant } from "../src/stdlib/temporal/instant.js";
import { PlainDate } from "../src/stdlib/temporal/plain-date.js";
import { PlainDateTime } from "../src/stdlib/temporal/plain-date-time.js";
import { ZonedDateTime } from "../src/stdlib/temporal/zoned-date-time.js";
import { builtInUses } from "./helpers/built-in-trace.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";

const DAY = 86400;

/** Zones whose rules have not changed for years, so that every Node knows them: both hemispheres, no summer time, none ever. */
const STABLE_ZONES = [
  "America/New_York",
  "America/St_Johns",
  "Europe/Berlin",
  "Europe/Dublin",
  "Australia/Lord_Howe",
  "Pacific/Auckland",
  "Asia/Kolkata",
  "Africa/Lagos",
];

/** The offset in seconds that Node's Intl gives. */
function createIntlOffset(timeZone: string): (second: number) => number {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  return (second) => {
    const parts = Object.fromEntries(format.formatToParts(second * 1000).map(({ type, value }) => [type, +value]));
    const { year, month, day, hour, minute, second: seconds } = parts;
    return Date.UTC(year!, month! - 1, day, hour, minute, seconds) / 1000 - second;
  };
}

const zonedAt = (second: number, timeZone: string) => new ZonedDateTime(BigInt(second) * 1_000_000_000n, timeZone);
const nameOf = (operation: () => unknown): string => {
  try {
    return String(operation());
  } catch (error) {
    return (error as Error).name;
  }
};

describe("the table of the time zones", () => {
  it("is the one its generator writes", () => {
    const { status, stderr } = spawnSync("node", ["scripts/generate-temporal-time-zones.mjs", "--check"], {
      encoding: "utf8",
    });
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  });

  it.each(STABLE_ZONES)("agrees with Node on %s from 1970 to 2100", (timeZone) => {
    const intlOffset = createIntlOffset(timeZone);
    const differences: string[] = [];
    for (let second = 0; second < 130 * 365.2425 * DAY; second += 17 * DAY) {
      const zoned = zonedAt(second, timeZone);
      if (zoned.offsetNanoseconds !== intlOffset(second) * 1e9) differences.push(String(zoned));
      const next = zoned.getTimeZoneTransition("next");
      if (next === null) continue;
      const change = next.epochMilliseconds / 1000;
      if (intlOffset(change - 1) === intlOffset(change)) differences.push(`no change at ${next}`);
      if (
        !zonedAt(change + 1, timeZone)
          .getTimeZoneTransition("previous")!
          .equals(next)
      )
        differences.push(`${next}`);
    }
    expect(differences).toEqual([]);
  });

  it("knows names in any case, keeps their spelling and compares their primary identifiers", () => {
    const kolkata = zonedAt(0, "asia/KOLKATA");
    expect(kolkata.timeZoneId).toBe("Asia/Kolkata");
    expect(kolkata.withTimeZone("Asia/Calcutta").timeZoneId).toBe("Asia/Calcutta");
    expect(kolkata.equals(zonedAt(0, "Asia/Calcutta"))).toBe(true);
    expect(kolkata.equals(zonedAt(0, "+05:30"))).toBe(false);
    expect(nameOf(() => zonedAt(0, "Asia/Kolkat"))).toBe("RangeError");
    expect(nameOf(() => zonedAt(0, "=Asia/Kolkata"))).toBe("RangeError");
  });
});

describe("a change of the clock", () => {
  const berlin = (dateTime: string, disambiguation: "compatible" | "earlier" | "later" | "reject") =>
    nameOf(() => PlainDateTime.from(dateTime).toZonedDateTime("Europe/Berlin", { disambiguation }));

  it("skips a time", () => {
    expect(berlin("2025-03-30T02:30", "compatible")).toBe("2025-03-30T03:30:00+02:00[Europe/Berlin]");
    expect(berlin("2025-03-30T02:30", "later")).toBe("2025-03-30T03:30:00+02:00[Europe/Berlin]");
    expect(berlin("2025-03-30T02:30", "earlier")).toBe("2025-03-30T01:30:00+01:00[Europe/Berlin]");
    expect(berlin("2025-03-30T02:30", "reject")).toBe("RangeError");
  });

  it("repeats a time", () => {
    expect(berlin("2025-10-26T02:30", "compatible")).toBe("2025-10-26T02:30:00+02:00[Europe/Berlin]");
    expect(berlin("2025-10-26T02:30", "earlier")).toBe("2025-10-26T02:30:00+02:00[Europe/Berlin]");
    expect(berlin("2025-10-26T02:30", "later")).toBe("2025-10-26T02:30:00+01:00[Europe/Berlin]");
    expect(berlin("2025-10-26T02:30", "reject")).toBe("RangeError");
  });

  it("makes days of other lengths", () => {
    const hours = (text: string) => ZonedDateTime.from(text).hoursInDay;
    expect(hours("2025-03-30[Europe/Berlin]")).toBe(23);
    expect(hours("2025-10-26[Europe/Berlin]")).toBe(25);
    expect(hours("2025-04-06[Australia/Lord_Howe]")).toBe(24.5);
    // Samoa had no 30 December 2011.
    expect(String(new PlainDate(2011, 12, 30).toZonedDateTime("Pacific/Apia"))).toBe(
      "2011-12-31T00:00:00+14:00[Pacific/Apia]",
    );
    // In São Paulo the clock went from midnight to one o'clock.
    expect(String(new PlainDate(2018, 11, 4).toZonedDateTime("America/Sao_Paulo"))).toBe(
      "2018-11-04T01:00:00-02:00[America/Sao_Paulo]",
    );
  });

  it("counts in days of the calendar and in exact hours", () => {
    const before = ZonedDateTime.from("2025-03-29T12:00[Europe/Berlin]");
    expect(String(before.add({ days: 1 }))).toBe("2025-03-30T12:00:00+02:00[Europe/Berlin]");
    expect(String(before.add({ hours: 24 }))).toBe("2025-03-30T13:00:00+02:00[Europe/Berlin]");
    const after = before.add({ hours: 24 });
    expect(String(before.until(after, { largestUnit: "day" }))).toBe("P1DT1H");
    expect(String(before.until(after))).toBe("PT24H");
    expect(Duration.from({ days: 1 }).total({ unit: "hour", relativeTo: before })).toBe(23);
  });
});

describe("an offset in a string", () => {
  it("must be one of the zone, to the minute where it has no seconds", () => {
    const from = (offset: string, option?: "use" | "ignore" | "prefer") =>
      nameOf(() => ZonedDateTime.from(`1880-01-01T12:00${offset}[Europe/Berlin]`, option && { offset: option }));
    const local = "1880-01-01T12:00:00+00:53[Europe/Berlin]";
    expect([from("+00:53"), from("+00:53:28"), from("+00:53:00"), from("+01:00")]).toEqual([
      local,
      local,
      "RangeError",
      "RangeError",
    ]);
    expect([from("+01:00", "ignore"), from("+01:00", "prefer")]).toEqual([local, local]);
    expect(from("+01:00", "use")).toBe("1880-01-01T11:53:28+00:53[Europe/Berlin]");
    expect(ZonedDateTime.from(local).offset).toBe("+00:53:28");
    expect(Instant.from("1880-01-01T00:00Z").toString({ timeZone: "Europe/Berlin" })).toBe("1880-01-01T00:53:28+00:53");
  });
});

describe("the running time zones", () => {
  it("read no built-in", () => {
    const library = `(() => { ${linkedTemporalLibrary()}\nreturn Temporal; })()`;
    const uses = builtInUses(library, ({ PlainDateTime: DateTime, ZonedDateTime: Zoned }) => {
      for (const timeZone of ["Europe/Berlin", "america/new_york", "Asia/Kolkata", "Australia/Lord_Howe"]) {
        for (const year of [1850, 1975, 2025, 2300]) {
          const zoned = new DateTime(year, 3, 30, 2, 30).toZonedDateTime(timeZone);
          expect(Zoned.from(zoned.toString()).equals(zoned)).toBe(true);
          expect(zoned.until(zoned.add({ months: 7, hours: 5 }), { largestUnit: "month" }).sign).toBe(1);
          expect(zoned.round("day").hoursInDay).toBeGreaterThan(22);
          zoned.getTimeZoneTransition("next");
          zoned.getTimeZoneTransition("previous");
        }
      }
    });
    expect(uses).toEqual([]);
  });
});
