// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { programOnPackage } from "./helpers/program-on-package.js";

const PROVIDER_SOURCE = `
var EPOCH_MS = 1704112440000;

// (1) the polyfill's \`Rt\` / \`Fn\` pair, verbatim in shape.
function Rt(id) { return /^[+-]/.test(id) ? { offsetMinutes: 60 } : { tzName: id }; }
export function optionalReadTypeof(id) { return typeof Rt(id).offsetMinutes; }
export function optionalReadIsUndefined(id) { return Rt(id).offsetMinutes === undefined ? 1 : 0; }
export function offsetBranch(id) {
  var n = Rt(id).offsetMinutes;
  return void 0 !== n ? "FIXED:" + String(6e10 * n) : "NAMED";
}

// (2) the Intl options bag.
function formatter(id) {
  return new Intl.DateTimeFormat("en-us", {
    timeZone: id, hour12: false, era: "short",
    year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", second: "numeric",
  });
}
// typeof, not the value: ICU resolves "numeric" to "2-digit" under hourCycle
// h23, and that mapping is ICU-version-dependent. Present vs absent is the fact.
export function resolvedHour(id) { return typeof formatter(id).resolvedOptions().hour; }
export function resolvedEra(id) { return typeof formatter(id).resolvedOptions().era; }
export function formatPartCount(id) { return formatter(id).format(EPOCH_MS).split(/[^\\w]+/).length; }

// the composed thing: GetNamedTimeZoneOffsetNanoseconds("UTC", EPOCH_MS) === 0.
function utcEpochMs(y, mo, d, h, mi, s, ms) {
  var lo = y % 400;
  var cycles = (y - lo) / 400;
  var date = new Date;
  date.setUTCHours(h, mi, s, ms);
  date.setUTCFullYear(lo, mo - 1, d);
  return date.getTime() + 12622780800000 * cycles;
}
export function namedZoneOffsetNs(id) {
  var n = Rt(id).offsetMinutes;
  if (void 0 !== n) return 6e10 * n;
  var parts = formatter(id).format(EPOCH_MS).split(/[^\\w]+/);
  if (parts.length !== 7) throw new RangeError("expected 7 parts, got " + parts.length);
  var month = +parts[0], day = +parts[1], year = +parts[2];
  var hour = "24" === parts[4] ? 0 : +parts[4];
  var minute = +parts[5], second = +parts[6];
  var msec = EPOCH_MS % 1000;
  if (msec < 0) msec += 1000;
  return 1e6 * (utcEpochMs(year, month, day, hour, minute, second, msec) - EPOCH_MS);
}

// consumer-only controls — green on BOTH sides of the fix.
export function dateGetters() {
  var d = new Date(EPOCH_MS);
  return [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()].join(",");
}
export function bigintDivide() { return Number(1704112440000000000n / 1000000n); }
export function plainObjectMiss() { var o = { tzName: "UTC" }; return typeof o.offsetMinutes; }
`;

const IMPORTED = [
  "optionalReadTypeof",
  "optionalReadIsUndefined",
  "offsetBranch",
  "resolvedHour",
  "resolvedEra",
  "formatPartCount",
  "namedZoneOffsetNs",
  "dateGetters",
  "bigintDivide",
  "plainObjectMiss",
] as const;

const CONSUMER_PROBES = `
export function pOptionalTypeofMiss() { return optionalReadTypeof("UTC"); }
export function pOptionalTypeofHit() { return optionalReadTypeof("+01:00"); }
export function pOptionalIsUndefined() { return optionalReadIsUndefined("UTC"); }
export function pOffsetBranchNamed() { return offsetBranch("UTC"); }
export function pOffsetBranchFixed() { return offsetBranch("+01:00"); }
export function pResolvedHour() { return resolvedHour("UTC"); }
export function pResolvedEra() { return resolvedEra("UTC"); }
export function pFormatPartCount() { return formatPartCount("UTC"); }
export function pNamedZoneOffsetNs() { return namedZoneOffsetNs("UTC"); }
export function pDateGetters() { return dateGetters(); }
export function pBigintDivide() { return bigintDivide(); }
export function pPlainObjectMiss() { return plainObjectMiss(); }
`;

/** What Node answers for every probe. */
const EXPECTED: Record<string, unknown> = {
  pOptionalTypeofMiss: "undefined",
  pOptionalTypeofHit: "number",
  pOptionalIsUndefined: 1,
  pOffsetBranchNamed: "NAMED",
  pOffsetBranchFixed: "FIXED:3600000000000",
  pResolvedHour: "string",
  pResolvedEra: "string",
  pFormatPartCount: 7,
  pNamedZoneOffsetNs: 0,
  pDateGetters: "2024,0,1,12,34",
  pBigintDivide: 1704112440000,
  pPlainObjectMiss: "undefined",
};

describe("#5378 — the epoch -> ISO-parts primitives a linked Temporal ZonedDateTime read needs", () => {
  it("the parts of a point in time in a named zone", async () => {
    const program = await programOnPackage(PROVIDER_SOURCE, CONSUMER_PROBES, IMPORTED.join(", "));
    const answers = Object.fromEntries(Object.keys(EXPECTED).map((name) => [name, program[name]!()]));
    expect(answers).toEqual(EXPECTED);
  }, 480_000);
});
