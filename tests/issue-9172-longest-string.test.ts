// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9172) A String method asked for a text longer than V8's longest throws its RangeError and does not stop the program.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#9172 a text past the longest string is a RangeError", () => {
  it.each([
    [
      "repeat, on a string and on a value without a type",
      `function name(f) { try { return f().length; } catch (e) { return e.name + ": " + e.message; } }
function repeat(s, n) { return s.repeat(n); }
var out = [name(function () { return "a".repeat(536870889); }), name(function () { return repeat("ab", 268435445); }),
  name(function () { return repeat("a", 1e9); }), repeat("ab", 3)].join("|");`,
    ],
    [
      "padStart and padEnd",
      `function name(f) { try { return f().length; } catch (e) { return e.name + ": " + e.message; } }
function pad(s, n) { return s.padStart(n, "ab"); }
var out = [name(function () { return "a".padEnd(536870889); }), name(function () { return pad("a", 536870912); }), pad("a", 4)].join("|");`,
    ],
  ])("%s", (_name, body) => agrees(body));
});
