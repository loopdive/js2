// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("returns the non-global match with captures and coerces the original cursor", async () => {
  await agreesWithNode(
    `
      var reads = 0, regex = /(a)(z)?(12)/;
      var cursor = { valueOf: function () { reads++; return 99; } };
      regex.lastIndex = cursor;
      var m = "ba12".match(regex), n = "xyz".match("y"), e = "x".match();
      var invalid = false;
      try { "x".match("("); } catch (error) { invalid = error instanceof SyntaxError; }
      var out = m[0] + ":" + String(m[2]) + ":" + m[3] + ":" + m.index + ":" + m.input
        + ":" + String(regex.lastIndex === cursor) + ":" + reads + ":" + n[0] + ":" + e[0] + ":" + invalid;
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);

it("handles global, sticky and Unicode empty matches and the own lastIndex write", async () => {
  await agreesWithNode(
    `
      var regex = /a/g, pinned = /a/gy;
      regex.lastIndex = { valueOf: function () { throw 1; } };
      var m = "ababa".match(regex), n = "a💡b".match(/(?:)/gu), s = "aba".match(pinned);
      var absent = "b".match(regex);
      var frozen = /a/g, failed = false;
      Object.defineProperty(frozen, "lastIndex", { writable: false });
      try { "ba".match(frozen); } catch (error) { failed = error instanceof TypeError; }
      var out = m.length + ":" + String(m.index) + ":" + m[2] + ":" + regex.lastIndex + ":"
        + n.length + ":" + n[3].length + ":" + s.length + ":" + pinned.lastIndex + ":" + absent + ":" + failed;
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);

it("calls a RegExp operand's own exec method and returns its result", async () => {
  await agreesWithNode(
    `
    var regex = /a/;
    regex.exec = function (subject) { return {text:subject + this.source}; };
    var out = "abc".match(regex).text;
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);

it("searches backwards after receiver, needle and position coercion", async () => {
  await agreesWithNode(
    `
      var trace = { value: "" }, last = String.prototype.lastIndexOf;
      var receiver = { toString: function () { trace.value += "r"; return "💡a💡a"; } };
      var needle = { toString: function () { trace.value += "n"; return "💡"; } };
      var position = { valueOf: function () { trace.value += "p"; return NaN; } };
      var out = last.call(receiver, needle, position) + ":" + trace.value
        + ":" + "aba".lastIndexOf("a") + ":" + "aba".lastIndexOf("a", -1)
        + ":" + "aba".lastIndexOf("", 100) + ":" + "aba".lastIndexOf("ababa")
        + ":" + "aba".indexOf("a", 1);
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);
