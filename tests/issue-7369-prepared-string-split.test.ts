// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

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

it("uses the original matcher on a private sticky cursor, preserving captures and UTF-16 indices", async () => {
  await agreesWithNode(
    `
      var separator=/(,)|;/g;
      separator.lastIndex = 42;
      var a = "a,b;c".split(separator, 4), b = "a💡b".split(/(?:)/u);
      var c = "".split(/a/), d = "".split(/(?:)/), e = "x".split(/x/,0);
      var out = a.length+":"+a[0]+":"+a[1]+":"+a[2]+":"+String(a[3])+":"+separator.lastIndex
       +":"+b.length+":"+b[1]+":"+c.length+":"+d.length+":"+e.length;
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);

// (#7826) The protocol is checked at run time: an own property is the named site abort; a replaced
// RegExp.prototype.exec aborts at the write, in the kernel's named abort of the fixed %RegExp.prototype%.
it.each<[string, string | undefined]>([
  [
    'Object.defineProperty(separator, "flags",{get:function(){trace+="f";return "i";}});',
    "String.prototype.split on a RegExp with an own property besides lastIndex",
  ],
  [
    'Object.defineProperty(separator, "constructor",{get:function(){trace+="c";return undefined;}});',
    "String.prototype.split on a RegExp with an own property besides lastIndex",
  ],
  ['RegExp.prototype.exec = function(){trace+="e";return null;};', undefined],
])(
  "aborts split at run time where %s can be observed through the RegExp protocol",
  async (setup, reason) => {
    const source = `var trace=""; var separator=/a/; ${setup} var pieces="aA".split(separator); var out=trace+pieces.length;`;
    expect(freshRealmOut(source)).toMatch(/^[fce]/);
    const frame = await abortsAtRunTime(source, { ...runnerOptions(), deferTopLevelInit: true }, reason, freshRealmOut);
    if (reason === undefined) expect(frame).toMatch(/:builtins:unmodelled:%RegExp\.prototype%$/);
  },
  300_000,
);

it("refuses a custom Symbol.split instead of stringifying the separator", async () => {
  const source = `
    var separator = {};
    separator[Symbol.split] = function () { return "custom"; };
    var out = "text".split(separator);
  `;
  expect(freshRealmOut(source)).toBe("custom");
  expect(await refusal(source, runnerOptions())).toBeTruthy();
}, 300_000);
