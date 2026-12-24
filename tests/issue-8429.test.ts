// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("replaces every occurrence of a string, an empty one at every position", async () => {
  await agrees(`
    var out = ["aXbXc".replaceAll("X", "-"), "abc".replaceAll("", "_"), "".replaceAll("", "abc"), "aaaaa".replaceAll("aa", "b"),
      "abc".replaceAll("z", "$&"), "aXbXc".replaceAll("X", "[$&$$$\`$'$1$01$<n>$]"), "xx".replaceAll("x"),
      "null1".replaceAll(null, undefined), "a1a".replaceAll("a", function (m, p, s) { return m + p + s + arguments.length; }),
      "\\ud83d\\ude00".replaceAll("", "-").length].join("|");
  `);
}, 600000);

it("can be called through a value, converts in order and lets errors through", async () => {
  await agrees(`
    var log = "", f = String.prototype.replaceAll, out = f.name + f.length;
    function text(name, value) { var o = {}; o.toString = function () { log += name; return value; }; return o; }
    function t(run) { try { out += "|" + run(); } catch (e) { out += "|" + e.name; } }
    t(function () { return f.call(null, "a", "b"); });
    t(function () { return f.call(1212, 2, "x"); });
    t(function () { return f.apply("a.a", [".", "$$"]); });
    t(function () { return f.call(text("t", "aba"), text("s", "a"), text("r", "$&!")) + log; });
    t(function () { return "aba".replaceAll("a", function () { throw new RangeError("e"); }); });
  `);
}, 600000);

it("replaces by a global RegExp and refuses one that is not", async () => {
  await agrees(`
    var out = "", forged = /a/g, sticky = /a/gy;
    function t(run) { try { out += "|" + run(); } catch (e) { out += "|" + e.name; } }
    Object.defineProperty(forged, "flags", { value: "" });
    sticky.lastIndex = 1;
    t(function () { return "aXbX".replaceAll(/(X)/g, "$1$&"); });
    t(function () { return "aXbX".replaceAll(/(X)/g, function (m, c, p) { return c + p; }); });
    t(function () { return "aXbX".replaceAll(/X/, "y"); });
    t(function () { return "aab".replaceAll(forged, "z"); });
    t(function () { return "aab".replaceAll(RegExp.prototype, "z"); });
    t(function () { return "aabaa".replaceAll(sticky, "z") + sticky.lastIndex; });
  `);
}, 600000);

it("asks the search value for @@match, flags and @@replace in that order", async () => {
  await agrees(`
    var out = "", log = "", own = {}, like = { get flags() { log += "f"; return "i"; } }, bare = { flags: null }, bad = {};
    function t(run) { try { out += "|" + run(); } catch (e) { out += "|" + e.name; } }
    own[Symbol.replace] = function (s, r) { return typeof s + r; };
    like[Symbol.match] = bare[Symbol.match] = true;
    bad[Symbol.replace] = 3;
    t(function () { return "abc".replaceAll(own, "q"); });
    t(function () { return "abc".replaceAll(like, "q") });
    t(function () { return "abc".replaceAll(bare, "q"); });
    t(function () { return "abc".replaceAll(bad, "q"); });
    out += log;
  `);
}, 600000);
