// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8297 — on the Prepared path a Date has its strings: `Date()` answers the frozen clock's ToDateString,
// Date.prototype.toString and valueOf are the realm's (`js.object.date-to-string`), ToPrimitive of a Date answers the
// default hint as String, and `new Date(value)` parses a string (`js.object.date-parse`) and converts an object by
// ToPrimitive. Node runs the same source with TZ=UTC. Each compile takes seconds, so the sub-checks are batched.
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { agreesWithNode, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;
const utcOut = (body: string): string =>
  execFileSync(process.execPath, ["-e", `${body}\nprocess.stdout.write(String(out));`], {
    env: { ...process.env, TZ: "UTC" },
  }).toString();
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), utcOut);

it(
  "Date() answers the frozen clock's string and ignores its arguments",
  async () => {
    // Node's clock moves, so the frozen answer is asserted directly.
    const epoch = JSON.stringify("Thu Jan 01 1970 00:00:00 GMT+0000 (Coordinated Universal Time)");
    const source = (check: string) => `var s = Date(2000, 1); if (${check}) throw 1;`;
    expect(await runPrepared(source(`s !== ${epoch} || s !== new Date().toString()`), runnerOptions())).toBe(
      "returned",
    );
    expect(await runPrepared(source(`s === ${epoch}`), runnerOptions())).toBe("threw");
  },
  SLOW,
);

it(
  "ToPrimitive of a Date answers the default hint as String and the number hint by valueOf",
  async () =>
    agrees(`var d = new Date(1460467283024);
var parts = [String(d), d + "", "" + d, d + 1, +d, d - 0, d * 1, d.toString(), d.valueOf(), d.getTime(),
  new Date(5) < new Date(6), new Date(6) <= new Date(5), d == d.toString(), d == d.valueOf(), String(new Date(NaN)),
  new Date(NaN) + "", String(new Date(-1)), String(new Date(-62198755200000)), String(new Date(8.64e15))];
var toString = Date.prototype.toString, valueOf = Date.prototype.valueOf;
parts.push(toString.call(d) === String(d), valueOf.call(d), toString.length, valueOf.length);
try { toString.call({}); } catch (e) { parts.push(e instanceof TypeError); }
try { valueOf.call(1); } catch (e) { parts.push(e instanceof TypeError); }
var own = new Date(0);
own.toString = function () { return "own"; };
parts.push(own + "", String(own), +own);
var out = parts.join("|");`),
  SLOW,
);

it(
  "new Date(value) copies a Date, parses a string and converts any other value by ToPrimitive, then ToNumber",
  async () =>
    agrees(`var d = new Date(1460467283024);
var v = { valueOf: function () { return 42; } };
var s = { toString: function () { return "1970-01-02T00:00:00Z"; }, valueOf: function () { return {}; } };
var parts = [new Date(d).getTime(), new Date("bogus").getTime(), new Date({}).getTime(), new Date(true).getTime(),
  new Date(null).getTime(), new Date(undefined).getTime(), new Date("1970-01-01T00:00:00.123Z").getTime(),
  new Date(d.toString()).getTime(), new Date("Thu, 01 Jan 1970 00:00:01 GMT").getTime(),
  new Date("2016-04-12").getTime(), new Date(v).getTime(), new Date(s).getTime()];
// Strings that end inside the weekday test (four code units read past a three-letter token); zones after GMT / UTC
// letters and runs of spaces; the end of a day (24:00) only with no minutes, seconds or milliseconds; -000000.
var strings = ["nope", "Tue,", "Tue ", "ab12", "x", "", "Thu Jan 01 1970 00:00:00 GMT+0100",
  "Thu Jan 01 1970 00:00:00 GMT-0130", "Thu, 01 Jan 1970 00:00:00 UTC+01:00", "Jan  1 1970", "Thu,  01 Jan 1970",
  "2020-01-01T24:00:00Z", "2020-01-01T24:30:00Z", "2020-01-01T24:00:00.001Z", "Jan 1 1970 24:30",
  "-000000-01-01T00:00:00Z", "+000000-01-01T00:00:00Z"];
for (var i = 0; i < strings.length; i++) parts.push(new Date(strings[i]).getTime());
// A function's source text never parses.
parts.push(new Date(function () {}).getTime());
var out = parts.join(",");`),
  SLOW,
);

it(
  "a date string's AM, PM and zone count, and text the parser does not know is no date (#8866)",
  async () => {
    const day = "Sat, 01 Jan 2000 ";
    const times = [
      "11:02:03 PM",
      "11:02:03 AM",
      "12:00 AM",
      "12:00 PM",
      "1:02 pm",
      "0:30 PM",
      "13:00 PM",
      "24:00 PM",
      "11:02 PM PST",
      "11:02 PM GMT+0100",
      "AM PM",
      "10:00 GMT",
      "10:00 UTC",
      "10:00 UT",
      "10:00Z",
      "10:00 EST",
      "10:00 edt",
      "10:00 CST",
      "10:00 CDT",
      "10:00 MST",
      "10:00 MDT",
      "10:00 PST",
      "10:00 PDT",
      "10:00 PST+0100",
      "10:00 GMT +0100",
      "10:00 +01:30",
      "10:00 CET",
      "10:00 ESTX",
      "10:00 foo",
      "10:00 GMT-0800 (PST)",
      "(a) ",
      "10:00\t GMT\r\n",
      "10:00 (open",
      "10:00 (a) (b)",
      "PM",
      "PM GMT",
    ];
    const years = [
      "Jan 1 10000",
      "Fri Dec 31 9999 23:59:59 GMT",
      "Sep 13 275760",
      "Sep 13 275760 00:00:01",
      "Jan 1 999999",
      "Jan 1 200010:00",
    ];
    await agrees(`var strings = ${JSON.stringify([...times.map((time) => day + time), ...years])}, out = "";
for (var i = 0; i < strings.length; i++) out += new Date(strings[i]).getTime() + ",";
var times = [0, 253402300799000, 253402300800000, 8.64e15];
for (var i = 0; i < times.length; i++) out += new Date(new Date(times[i]).toString()).getTime() === times[i];`);
    // Node reads a time behind a comment, a zone behind one and a year of six digits; here they are no date, and
    // never a wrong time.
    const unread = [day + "(a) 10:00", day + "10:00 (a) PST", day + "10:00 5", "Sat Jan 012000"];
    expect(
      await runPrepared(
        `var s = ${JSON.stringify(unread)}; for (var i = 0; i < s.length; i++) if (!isNaN(new Date(s[i]).getTime())) throw 1;`,
        runnerOptions(),
      ),
    ).toBe("returned");
  },
  SLOW,
);

it(
  "a program without a function of its own converts a Date without the dispatcher",
  async () => agrees(`var out = String(new Date(0)) + (new Date(5) - 0) + (new Date(7) > new Date(6));`),
  SLOW,
);
