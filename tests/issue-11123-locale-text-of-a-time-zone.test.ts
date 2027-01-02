// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#11123) The locale text of a Temporal.ZonedDateTime without Intl has one name for all names of a time zone.
import { expect, it } from "vitest";
import { ZonedDateTime } from "../src/stdlib/temporal/zoned-date-time.js";

const at = (timeZone: string) => new ZonedDateTime(0n, timeZone);

it("is the same for two names of a zone", () => {
  expect(at("Asia/Calcutta").toLocaleString()).toBe(at("Asia/Kolkata").toLocaleString());
  expect(at("Asia/Calcutta").toString()).toBe("1970-01-01T05:30:00+05:30[Asia/Calcutta]");
});

it("keeps UTC and a fixed offset", () => {
  for (const zone of ["UTC", "+05:30"]) expect(at(zone).toLocaleString()).toBe(at(zone).toString());
});

it("does not change which zones are equal", () => {
  expect(at("Asia/Calcutta").equals(at("Asia/Kolkata"))).toBe(true);
  expect(at("+05:30").equals(at("Asia/Kolkata"))).toBe(false);
  expect(at("+05:30").equals(at("+05:30"))).toBe(true);
  expect(at("+00:00").equals(at("UTC"))).toBe(false);
});
