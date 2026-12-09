// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);
// Each case compiles and runs whole programs twice; a loaded box needs more than the default.
const SLOW = 180_000;

it(
  "a string search replaces its first occurrence with a template that holds no '$'",
  () =>
    agrees(`
    var o = { toString: function () { return "AB"; } };
    var out = ["xAByAB".replace("AB", "-"), "abc".replace("z", "-"), String(void 0).replace("e", undefined),
      "true".replace(true, 1), "aaa".replace("", "^"), "null!".replace(null, o)].join(",");
  `),
  SLOW,
);

it(
  "a function replacement is called with (matched, position, string) and its answer is converted",
  () =>
    agrees(`
    var seen = [];
    var r = "gnullunaa".replace(null, function (m, at, s) { seen.push(m, at, s, this === undefined); return at + 1; });
    var o = { toString: function () { return "B"; } };
    var n = "abc".replace("b", function () { return o; });
    var out = [r, n, seen.join("|"), "x".replace("y", function () { throw 1; })].join(",");
  `),
  SLOW,
);

it(
  "ToString of this, the search and the template run in the specification's order",
  () =>
    agrees(`
    var log = [];
    var s = { toString: function () { log.push("s"); return "a"; } };
    var t = { toString: function () { log.push("t"); return "b"; } };
    var self = { toString: function () { log.push("this"); return "cat"; }, replace: String.prototype.replace };
    var out = self.replace(s, t) + ":" + log.join(",");
  `),
  SLOW,
);

it(
  "a template that holds '$' is unused where the string search finds nothing",
  () => agrees(`var out = ["abc".replace("z", "[$&]"), "abc".replace("z", "$$")].join(",");`),
  SLOW,
);

it(
  "a template that holds '$' replacing a string search's match is the run-time abort",
  () =>
    abortsAtRunTime(
      `var out = "abc".replace("b", "[$&]");`,
      runnerOptions(),
      "String.prototype.replace with a string search and a replacement template that holds '$'",
    ),
  SLOW,
);
