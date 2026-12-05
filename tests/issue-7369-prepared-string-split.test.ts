// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("splits native UTF-16 strings and applies ToUint32 in observable order", async () => {
  await agreesWithNode(
    `
    var trace = { value: "" };
    var split = String.prototype.split;
    var receiver = { toString: function () { trace.value += "r"; return "abc"; } };
    var separator = { toString: function () { trace.value += "s"; return ""; } };
    var limit = { valueOf: function () { trace.value += "n"; return 4294967298; } };
    var a = split.call(receiver, separator, limit);
    var b = "a..b.".split(".", -4294967297);
    var c = "".split("");
    var d = "whole".split(undefined);
    var e = "x".split(separator, 18446744073709551616);
    var out = trace.value + ":" + a.length + a[1] + ":" + b.length + b[1] + b[3]
      + ":" + c.length + d[0] + e.length;
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);

it("uses the live method identity and returns an ordinary array of UTF-16 code units", async () => {
  await agreesWithNode(
    `
      var original = String.prototype.split;
      String.prototype.split = function () { return "override"; };
      var result = original.call("A💡Z", "", 3);
      var out = "text".split(".") + ":" + Array.isArray(result) + ":" + result.length
        + ":" + result[1].charCodeAt(0) + ":" + result[2].charCodeAt(0);
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);

it("refuses a possible RegExp separator before admitting the program", async () => {
  const diagnostics = await refusal('var out = "a,b".split(/,/);', runnerOptions());
  expect(diagnostics).toContain("possible RegExp separator");
}, 300_000);

it("refuses a custom Symbol.split instead of stringifying the separator", async () => {
  const source = `
    var separator = {};
    separator[Symbol.split] = function () { return "custom"; };
    var out = "text".split(separator);
  `;
  expect(freshRealmOut(source)).toBe("custom");
  expect(await refusal(source, runnerOptions())).toBeTruthy();
}, 300_000);
