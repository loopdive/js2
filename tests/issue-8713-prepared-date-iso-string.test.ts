// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8713) `Date.prototype.toISOString` on the Prepared path. The ordinary pipeline's text is `tests/issue-2164-iso.test.ts`.
import { afterEach, describe, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());

describe("#8713 Date.prototype.toISOString on the Prepared path", () => {
  it("writes four-digit, signed six-digit and boundary years, and every field, as node", async () => {
    await agrees(`var times = [0, -1, 1, 999, 1460467283024, 951782400000, 253402300799999, 253402300800000,
  -62167219200000, -62167219200001, -62198755200001, 8.64e15, -8.64e15, 1e14 + 7, -1e14 - 7];
var parts = [];
for (var t = 0; t < times.length; t++) parts.push(new Date(times[t]).toISOString());
var text = new Date(Date.UTC(2021, 11, 31, 23, 59, 58, 7)).toISOString();
parts.push(text, text.length, typeof text, text.indexOf("T"), text === "2021-12-31T23:59:58.007Z", text + "!");
var out = parts.join(",");`);
  }, 240_000);

  it("throws the RangeError of an invalid time and the TypeError of another receiver", async () => {
    await agrees(`var parts = [];
function tryIt(f) { try { parts.push(f()); } catch (e) {
  parts.push(e instanceof RangeError, e instanceof TypeError, e.name, e.message === "Invalid time value"); } }
var toISOString = Date.prototype.toISOString;
tryIt(function () { return new Date(NaN).toISOString(); });
tryIt(function () { return new Date(8.64e15 + 1).toISOString(); });
tryIt(function () { return toISOString.call({}); });
tryIt(function () { return toISOString.call(0); });
tryIt(function () { return toISOString.call(undefined); });
tryIt(function () { return toISOString.call(new Date(5)); });
tryIt(function () { return toISOString.apply(new Date(6), [1, 2]); });
parts.push(toISOString.name, toISOString.length, toISOString === Date.prototype["toISOString"]);
var out = parts.join(",");`);
  }, 240_000);
});
