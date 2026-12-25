// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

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
  "a template that holds '$' gives its GetSubstitution, where it is known and where it is not, for replace and replaceAll",
  () =>
    agrees(`
    var texts = ["abcab", "", "b", "x$b$&", "\\ud83d\\ude00b"], searches = ["b", "", "ab", "$", "\\ud83d"];
    var templates = ["$", "$$", "$&", "[$\`|$']", "$1$01$<a>$0", "$$&", "a$", "$$$", "-", "$&$&", "$x"];
    var out = "abc".replace("b", "[$&$$$\`$'$1$<n>$]") + "aba".replaceAll("a", "$&!") + "abc".replace("b", "x");
    texts.forEach(function (text) { searches.forEach(function (search) { templates.forEach(function (template) {
      out += "|" + text.replace(search, template) + "|" + text.replaceAll(search, template);
    }); }); });
  `),
  SLOW,
);
