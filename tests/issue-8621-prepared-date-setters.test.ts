// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8621) Date.prototype's component setters on the Prepared path, at a method call and through a value. A native
// program's local time is UTC, so node runs the same source with TZ=UTC.
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { DATE_COMPONENT_SETTERS } from "../src/shared/contracts/date-components.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;
const utcOut = (body: string): string =>
  execFileSync(process.execPath, ["-e", `${body}\nprocess.stdout.write(String(out));`], {
    env: { ...process.env, TZ: "UTC" },
  }).toString();
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), utcOut);
const NAMES = JSON.stringify(Object.keys(DATE_COMPONENT_SETTERS));

it("covers every component setter node has", () => {
  const setters = Object.getOwnPropertyNames(Date.prototype).filter((name) => name.startsWith("set"));
  expect([...Object.keys(DATE_COMPONENT_SETTERS), "setTime", "setYear"].sort()).toEqual(setters.sort());
});

it(
  "sets one component and every following one passed, across short years, negative years and invalid times",
  () =>
    agrees(`var names = ${NAMES};
var times = [0, 1460467283024, -60000000000000, -62198755200001, 8.64e15, NaN];
var parts = [];
function set(d, name, n) {
  if (n === 0) return d[name]();
  if (n === 1) return d[name](5);
  if (n === 2) return d[name](5, 13);
  if (n === 3) return d[name](5, -1, 40.9);
  return d[name](25, 61, -1, 1500);
}
for (var i = 0; i < names.length; i++) for (var t = 0; t < times.length; t++) for (var n = 0; n < 5; n++) {
  var d = new Date(times[t]);
  parts.push(set(d, names[i], n), d.getTime());
}
var out = parts.join(",");`),
  SLOW,
);

it(
  "reads the time value first, coerces every argument in order, and stores nothing in an invalid Date",
  () =>
    agrees(`var log = [], dt = new Date(0);
function arg(tag, v, time) { return { valueOf: function () { log.push(tag); if (time !== undefined) dt.setTime(time); return v; } }; }
log.push(dt.setHours(arg("h", 1, 1e12), arg("m", 2), arg("s", 3), arg("ms", 4)), dt.getTime());
dt.setTime(NaN);
log.push(dt.setMinutes(arg("m", 1, 5000), arg("s", 2)), dt.getTime());
dt.setTime(NaN);
log.push(dt.setFullYear(arg("y", 2001), arg("mo", 1)), dt.getTime());
dt.setTime(0);
log.push(dt.setMonth(undefined), dt.getTime(), dt.setDate(1), dt.setUTCFullYear(2000, undefined), dt.getTime());
dt.setTime(0);
log.push(dt.setMonth("2", null), dt.setDate(true), dt.setHours(1e300), dt.getTime());
dt.setTime(7);
try { dt.setSeconds(1, { valueOf: function () { throw "stop"; } }); } catch (e) { log.push(e, dt.getTime()); }
var out = log.join(",");`),
  SLOW,
);

it(
  "setFullYear reads the time value before the year's valueOf changes it (§21.4.4.21 step 3), where V8 reads it after",
  () =>
    agreesWithNode(
      `var dt = new Date(NaN);
var year = { valueOf: function () { dt.setTime(5000); return 2001; } };
var out = String(dt.setFullYear(year, 1));`,
      true,
      runnerOptions(),
      () => String(Date.UTC(2001, 1)),
    ),
  SLOW,
);

it(
  "answers through a value, call and apply, with node's name and length, and refuses a receiver that is no Date",
  () =>
    agrees(`var names = ${NAMES}, parts = [];
for (var i = 0; i < names.length; i++) {
  var f = Date.prototype[names[i]], d = new Date(1e12);
  parts.push(f.name, f.length, f.call(d, 3), f.apply(d, [4, 5]), f.apply(d, []), d.getTime());
  try { f.call({}, { valueOf: function () { parts.push("coerced"); } }); } catch (e) { parts.push(e instanceof TypeError); }
}
var out = parts.join(",");`),
  SLOW,
);

it(
  "keeps a program's own setHours",
  () => agrees(`var o = { setHours: function (h) { return h + 1; } }; var out = String(o.setHours(1));`),
  SLOW,
);
