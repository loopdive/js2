// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8055 — String.prototype.repeat on the Prepared standalone path (§22.1.3.18): ToString(this), then
// ToIntegerOrInfinity(count), a RangeError for a negative or infinite count, "" for a count of 0. Each program is
// checked against node (tests/helpers/prepared-node-agreement.ts).
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#8055 — String.prototype.repeat agrees with node", () => {
  it.each([
    [
      "counts: integral, fractional, 0, absent, undefined, NaN, a numeric string, an empty receiver, typed",
      `function rp(s, n) { return s.repeat(n) + "|"; }
function none(s) { return s.repeat() + "|"; }
var typed = "ab";
var out = rp("ab", 3) + rp("ab", 2.9) + rp("ab", 0) + rp("ab", -0.5) + rp("ab", undefined) + rp("ab", NaN)
  + rp("xy", "2") + rp("", 5) + rp("", 1e9) + none("ab") + typed.repeat(2) + "x".repeat(1024).length;`,
    ],
    [
      "a negative or infinite count throws the RangeError; the count converts after the receiver",
      `var log = "";
var r = { toString: function () { log += "r"; return "q"; } };
var n = { valueOf: function () { log += "n"; return 2; } };
function re(s, c) { try { return s.repeat(c); } catch (e) { return e instanceof RangeError ? "RE" : "other"; } }
var rp = String.prototype.repeat;
var out = re("a", -1) + re("a", Infinity) + re("a", -Infinity) + re("", -1) + rp.call(r, n) + log
  + re("ab", 2 ** 31);`,
    ],
    [
      "a receiver of undefined or null throws the TypeError",
      `function te(g) { try { g(); return "none"; } catch (e) { return e instanceof TypeError ? "TE" : "other"; } }
var rp = String.prototype.repeat;
var out = te(function () { rp.call(undefined, 1); }) + te(function () { rp.call(null, 1); }) + rp.call(12, 2);`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);
});
