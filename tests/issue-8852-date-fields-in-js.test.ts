// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8852) The fields of a time value are read by library functions the compiler compiles itself.
import { expect, it } from "vitest";
import { lowerLibraryFunction } from "../src/ir/self-hosted-ir.js";
import { CIVIL_FIELD } from "../src/stdlib/date/calendar.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());

const FIELDS = `
function fields(d) {
  return [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCDay(), d.getUTCHours(), d.getUTCMinutes(),
    d.getUTCSeconds(), d.getUTCMilliseconds()];
}`;

it(
  "reads node's fields at the edges of days, months, centuries, eras and the time range",
  () =>
    agrees(`${FIELDS}
var DAY = 86400000, times = [0, -0, 1, -1, 999, 1000, 59999, 60000, 3599999, 3600000, 8.64e15, -8.64e15, NaN];
var days = [0, 11016, 11017, -25509, -25508, 47540, 47541, -135081, -135080, -719469, -719468, -719528, -865566, 99999999];
for (var i = 0; i < days.length; i++) times.push(days[i] * DAY, days[i] * DAY - 1, days[i] * DAY + DAY - 1);
var parts = [];
for (var k = 0; k < times.length; k++) {
  var d = new Date(times[k]), all = fields(d);
  for (var j = 0; j < all.length; j++) parts.push(all[j] === 0 ? 1 / all[j] : all[j]);
}
var out = parts.join();`),
  SLOW,
);

it(
  "agrees with node over the whole time range",
  () =>
    agrees(`${FIELDS}
var h = 0;
for (var t = -8.64e15; t <= 8.64e15; t += 1234567890123) {
  var all = fields(new Date(t));
  for (var j = 0; j < all.length; j++) h = (h * 31 + all[j]) % 4294967291;
}
var out = String(h);`),
  SLOW,
);

it(
  "formats and sets a date by the same fields",
  () =>
    agrees(`var parts = [];
var times = [0, -62198755200000, -62167219200000, 951782400000, 8.64e15, -8.64e15];
for (var i = 0; i < times.length; i++) {
  parts.push(new Date(times[i]).toString().replace(/ \\(.*/, ""));
  var d = new Date(times[i]);
  parts.push(d.setUTCMonth(1), d.setUTCDate(31), d.setUTCHours(-1), d.setUTCFullYear(-1, 1, 29), d.setUTCMilliseconds(-1));
}
var out = parts.join(";");`),
  SLOW,
);

it("divides the day number in i32", () => {
  const text = JSON.stringify(lowerLibraryFunction(CIVIL_FIELD, () => 0).body, (_key, value) =>
    typeof value === "bigint" ? String(value) : value,
  );
  expect(text).toContain('"i32.div_s"');
  expect(text).not.toContain('"f64.div"');
});
