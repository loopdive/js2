// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9605 — on the Prepared path Date.prototype's toLocaleString, toLocaleDateString and toLocaleTimeString answer Node's texts
// (TZ=UTC, as every native Date) in a program without Intl.
import { execFileSync } from "node:child_process";
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;
/** Node's answer. Its engine may write a narrow space before AM and PM. */
const inUtc = (body: string): string =>
  execFileSync(process.execPath, ["-e", `${body}\nprocess.stdout.write(String(out));`], {
    env: { ...process.env, TZ: "UTC", LC_ALL: "en_US" },
  })
    .toString()
    .replaceAll("\u202f", " ");

it("the texts agree with Node's over the whole range and for an invalid time", { timeout: SLOW }, () =>
  agreesWithNode(
    `var parts = [];
var times = [0, -1, 1766666666123, 43200000, 43199999, 46800000, -62198755200000, -62135596800000, 8.64e15, -8.64e15, NaN];
for (var i = 0; i < 40; i++) times.push((((i * 7) % 40) / 40 - 0.5) * 1.7e16 + i * 86399123);
for (var i = 0; i < times.length; i++) {
  var d = new Date(times[i]);
  parts.push(d.toLocaleString(), d.toLocaleDateString(), d.toLocaleTimeString());
}
var out = parts.join("|");`,
    true,
    runnerOptions(),
    inUtc,
  ),
);

it("a method works as a value, and a receiver without a time value is a TypeError", { timeout: SLOW }, () =>
  agreesWithNode(
    `var parts = [];
var names = ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"];
for (var i = 0; i < names.length; i++) {
  var method = Date.prototype[names[i]];
  parts.push(method.call(new Date(5e10)));
  var receivers = [{}, 1, null, undefined];
  for (var j = 0; j < receivers.length; j++)
    try { method.call(receivers[j]); } catch (e) { parts.push(e instanceof TypeError); }
}
parts.push([new Date(0), 1].toLocaleString());
var out = parts.join("|");`,
    true,
    runnerOptions(),
    inUtc,
  ),
);
