// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9406: on the Prepared path Date.prototype's toUTCString (and its alias toGMTString), toDateString and toTimeString
// answer Node's texts (TZ=UTC, as every native Date), called directly and through a value.
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;
const utcOut = (body: string): string =>
  execFileSync(process.execPath, ["-e", `${body}\nprocess.stdout.write(String(out));`], {
    env: { ...process.env, TZ: "UTC" },
  }).toString();

it(
  "the texts of a time agree with Node's over the whole range, for an invalid time and through a value",
  async () => {
    const body = `var parts = [];
var times = [0, -1, 1766666666123, -62198755200000, -62167219200001, 253402300799999, 253402300800000, 3155760000000000,
  8.64e15, -8.64e15, 951782399999, NaN];
for (var i = 0; i < 40; i++) times.push((((i * 7) % 40) / 40 - 0.5) * 1.7e16 + i * 86399123);
var viaValue = Date.prototype.toUTCString;
for (var i = 0; i < times.length; i++) {
  var d = new Date(times[i]);
  parts.push(d.toUTCString(), d.toGMTString(), d.toDateString(), d.toTimeString(), d.toString(), viaValue.call(d));
}
var out = parts.join("|");`;
    expect(utcOut(body)).toContain("Thu, 01 Jan 1970 00:00:00 GMT|");
    await agreesWithNode(body, true, runnerOptions(), utcOut);
  },
  SLOW,
);

it(
  "a receiver without a time value is a TypeError; an instance's own method wins",
  async () =>
    agreesWithNode(
      `var parts = [];
var names = ["toUTCString", "toDateString", "toTimeString"];
for (var i = 0; i < names.length; i++) {
  var receivers = [{}, 1, null, undefined, Object.create(new Date(0))];
  for (var j = 0; j < receivers.length; j++)
    try { Date.prototype[names[i]].call(receivers[j]); } catch (e) { parts.push(e instanceof TypeError); }
}
var own = new Date(0);
own.toUTCString = function () { return "own"; };
parts.push(own.toUTCString(), Date.prototype.toGMTString === Date.prototype.toUTCString);
var out = parts.join("|");`,
      true,
      runnerOptions(),
      utcOut,
    ),
  SLOW,
);
