// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

it("matches a fresh RegExp literal after unrelated computed property writes", async () => {
  await agreesWithNode(
    `
      function set(object, key) { object[key] = 1; }
      function scan(input) { return input.match(/^[0-7]+/)[0]; }
      var cache = {};
      set(cache, "unrelated");
      var out = scan("123a") + ":" + scan("07");
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);

// (#8150) A write of RegExp.prototype.exec takes effect: match calls the program's exec (RegExpExec).
it("calls a replaced RegExp exec method when matching a fresh literal", async () => {
  await agreesWithNode(
    `RegExp.prototype.exec = function () { return null; }; var out = String("aaa".match(/a/) === null);`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);

it("uses Annex B substring bounds for a dynamic string receiver", async () => {
  await agreesWithNode(
    `
      function take(input, start, length) { return input.substr(start, length); }
      var log = { value: "" };
      var input = { substr: String.prototype.substr,
        toString: function () { log.value += "s"; return "abcd"; } };
      var start = { valueOf: function () { log.value += "i"; return -3.1; } };
      var length = { valueOf: function () { log.value += "l"; return 2.9; } };
      var out = take(input, start, length) + ":" + log.value
        + ":" + take("a💡b", 1, 2) + ":" + take("abcd", 2) + ":" + take("abcd", -Infinity, Infinity)
        + ":" + take("abcd", Infinity, 1) + ":" + take("abcd", 1, -2) + ":" + take("abcd", NaN, 1);
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);

it("uses the inherited RegExp matcher on an unbranded pattern before coercing the pattern", async () => {
  await agreesWithNode(
    `
      var trace = { value: "" }, parent = Object.create(RegExp.prototype), pattern = Object.create(parent);
      // \`global\` too: an older RegExp.prototype[@@match] reads it instead of \`flags\` (node 22 does).
      Object.defineProperty(parent, "flags", { value: "" });
      Object.defineProperty(parent, "global", { value: false });
      Object.defineProperty(parent, "exec", { value: function (subject) {
        trace.value += "e";
        return { result: this === pattern && subject === "z" };
      }});
      Object.defineProperty(pattern, "toString", { value: function () { trace.value += "p"; return "z"; } });
      var subject = { toString: function () { trace.value += "s"; return "z"; } };
      var inherited = String.prototype.match.call(subject, pattern);
      var plain = { match: function () { return null; }, toString: function () { return "z"; } };
      var out = String(inherited.result) + ":" + trace.value + ":" + "z".match(plain)[0];
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);

it("requires a real RegExp when the inherited matcher falls back to builtin exec", async () => {
  await agreesWithNode(
    `
      var pattern = Object.create(RegExp.prototype);
      Object.defineProperty(pattern, "flags", { value: "" });
      Object.defineProperty(pattern, "exec", { value: 7 });
      var out = "no error";
      try { "x".match(pattern); } catch (e) { out = String(e instanceof TypeError); }
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);

// (#7934) `Symbol.match` is a realm value now, so the program compiles; the match is the named run-time abort.
it("aborts at a match in a program that may override Symbol.match", async () => {
  const source = `var p={}; p[Symbol.match]=function () { return 73; }; var out = String("a".match(p));`;
  expect(freshRealmOut(source)).toBe("73");
  await abortsAtRunTime(source, runnerOptions(), "String.prototype.match in a program that may override Symbol.match");
}, 300_000);

it("reads source then flags from an inherited matcher before conversion", async () => {
  await agreesWithNode(
    `var p=Object.create(RegExp.prototype), log = {value:""};
    function val(tag, result) { return {toString: function () {log.value+=tag; return result;}}; }
    Object.defineProperty(p, "source", {get: function () {log.value+="s"; return val("S","b");}});
    Object.defineProperty(p, "flags", {get: function () {log.value+="f"; return val("F","i");}});
    Object.defineProperty(p, "toString", {value:function () {throw 7;}});
    var out = String(RegExp(p) === p) + ":" + new RegExp(p).test("B") + ":" + log.value;
    out += ":" + new RegExp(p, "").test("B") + ":" + log.value;`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);

// A program that names Symbol could override @@match, which the realm does not model.
it("aborts at an object RegExp pattern in a program that names the realm's Symbol, and constructs of a string", async () => {
  const construct = (pattern: string) => `var y = typeof Symbol("s"); function f(x) { return new RegExp(x).test("a"); }
    var out = f(${pattern}) + y;`;
  await agreesWithNode(construct(`"a"`), true, runnerOptions(), freshRealmOut);
  const reason = "RegExp construction with a possible Symbol.match override";
  await abortsAtRunTime(construct(`{toString: function () { return "a"; }}`), runnerOptions(), reason);
}, 300_000);

it("refuses the ToPrimitive of an object RegExp pattern in a program with a Symbol of its own", async () => {
  const source = `var Symbol = 1; var y = Symbol + 1; function f(x) { return new RegExp(x).test("a"); }
    var out = String(f("a")) + f({toString: function () { return "a"; }}) + y;`;
  expect(freshRealmOut(source)).toBe("truetrue2");
  expect(await refusal(source, runnerOptions())).toContain("ToPrimitive of an object in a program that names 'Symbol'");
}, 300_000);
