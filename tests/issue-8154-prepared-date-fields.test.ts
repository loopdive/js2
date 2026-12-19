// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8154 — on the Prepared path Date.prototype's component getters (local time is UTC: no realm holds a time-zone
// capability) and Annex B's getYear / setYear answer through the realm's `js.object.date-component`, at a method call
// and through a value; `new Date()` and `Date.now()` read the native program's frozen clock (+0, #8062); `Date.parse`
// is a held value. Node runs the same source with TZ=UTC. Each compile takes seconds, so the sub-checks are batched.
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;
const utcOut = (body: string): string =>
  execFileSync(process.execPath, ["-e", `${body}\nprocess.stdout.write(String(out));`], {
    env: { ...process.env, TZ: "UTC" },
  }).toString();
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), utcOut);

it(
  "answers every component getter, local and UTC, across negative years, days and invalid times",
  async () =>
    agrees(`var names = ["getFullYear", "getUTCFullYear", "getMonth", "getUTCMonth", "getDate", "getUTCDate",
  "getDay", "getUTCDay", "getHours", "getUTCHours", "getMinutes", "getUTCMinutes", "getSeconds", "getUTCSeconds",
  "getMilliseconds", "getUTCMilliseconds", "getTimezoneOffset", "getYear"];
var times = [0, -1, 1460467283024, -62198755200001, 8.64e15, -8.64e15, NaN];
var parts = [];
for (var t = 0; t < times.length; t++) {
  var d = new Date(times[t]);
  for (var n = 0; n < names.length; n++) parts.push(d[names[n]]());
}
var getYear = Date.prototype.getYear;
parts.push(getYear.call(new Date(2000, 0)), new Date(1899, 11, 31, 23, 59, 59, 999).getYear());
try { getYear.call({}); } catch (e) { parts.push(e instanceof TypeError); }
var out = parts.join(",");`),
  SLOW,
);

it(
  "setYear reads the time value before coercing the year, maps 0-99, clips and stores",
  async () =>
    agrees(`var parts = [];
var d = new Date(1970, 1, 2, 3, 4, 5, 6);
parts.push(d.setYear(71), d.getTime(), d.setYear(-0.5), d.getFullYear(), d.setYear(2000), d.setYear(275760));
var nan = new Date(NaN);
parts.push(nan.setYear(99), nan.getTime());
var reset = new Date(0);
parts.push(reset.setYear(), reset.getTime(), reset.setYear("x"));
var dt = new Date(0);
var result = dt.setYear({ valueOf: function () { dt.setTime(NaN); return 1; } });
parts.push(result, dt.getYear());
var setYear = Date.prototype.setYear;
try { setYear.call(null, 1); } catch (e) { parts.push(e instanceof TypeError); }
var out = parts.join(",");`),
  SLOW,
);

it(
  "new Date() and Date.now() read the frozen clock; Date.parse is held as a value",
  async () =>
    agreesWithNode(
      `var parts = [typeof Date.now(), new Date().getTime() === new Date().getTime(), typeof Date.parse,
  Date.parse.length, Date.parse.name, Object.getOwnPropertyDescriptor(Date, "parse").writable,
  Object.getOwnPropertyDescriptor(Date, "parse").value === Date.parse];
var out = parts.join(",");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a call of Date.parse and Date called as a function stay the realm's named aborts",
  async () => {
    // Its call is not modelled, so it traps. Since #8150 pins %Date%'s statics as values, the trap is in the
    // method-call dispatcher rather than at %Date%'s identity row; either way it never answers.
    await abortsAtRunTime("var t = (function () { return Date.parse('2000'); })();", runnerOptions());
    await abortsAtRunTime(
      "var s = Date();",
      runnerOptions(),
      "Date called as a function needs Date.prototype.toString",
    );
  },
  SLOW,
);

it(
  "an own method named like a Date getter stays the program's own; primitives construct by ToNumber",
  async () =>
    agrees(`var o = { getYear: function () { return 3; }, getDay: function (a) { return a; },
  setYear: function (y) { return y + 1; }, getMonth: function () { return 4; } };
var f = o.getMonth;
var d = new Date(0);
var parts = [o.getYear(), o.getDay(7), o.setYear(1), f.call(o), d.getYear(), typeof d.getDay,
  Date.prototype.getDay === d.getDay, "getHours" in Date.prototype];
parts.push(new Date(undefined).getTime(), new Date(null).getTime(), new Date(true).getTime());
var out = parts.join(",");`),
  SLOW,
);

it(
  "the frozen clock is standalone-only: a WASI Prepared program never reads +0 for the current time",
  async () => {
    // The Date legalization runs only on the wasmgc standalone native dynamic lane. A WASI program reading the clock
    // refuses instead (legacy WASI reads `clock_time_get`), so a busy-wait on Date.now() cannot spin on +0. If WASI
    // gains the dynamic lane, this fails: give it a real clock (#8062) or the abort, not the frozen time.
    const result = await compileAfterRpc("var start = Date.now(); var spent = Date.now() - start;", {
      ...runnerOptions(),
      target: "wasi",
    });
    expect(result.success).toBe(false);
    expect(result.errors.map((error) => error.message)).toContain(
      'ir/from-ast: identifier "Date" is not in scope in <module-init>',
    );
  },
  SLOW,
);
