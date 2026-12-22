// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("holds @@replace as a named function of RegExp.prototype", async () => {
  await agrees(`
    var r = RegExp.prototype[Symbol.replace], d = Object.getOwnPropertyDescriptor(RegExp.prototype, Symbol.replace);
    var sticky = /b/y;
    var out = [r.name, r.length, d.writable, d.enumerable, d.configurable, /b(c)/[Symbol.replace]("abcbc", "[$1$&$$]"),
      /b./g[Symbol.replace]("abcbd", "<$\`|$'>"), sticky[Symbol.replace]("ab", "x"), sticky.lastIndex].join("|");
  `);
}, 180000);

it("expands every reference over a program exec's own captures", async () => {
  await agrees(`
    var fake = { flags: "g", lastIndex: 0, n: 0, exec: function (s) {
      this.n++;
      if (this.n === 1) return { length: 3.7, 0: "bc", 1: "X", 2: undefined, index: 1.9, groups: { name: 7, "a b": "sp" } };
      if (this.n === 2) return { length: 12, 0: "e", 11: "EL", 1: "one", index: "4" };
      return null;
    } };
    var template = "($1)($2)($3)($11)($01)($00)($10)($<name>)($<a b>)($<zz>)($<open)($$)($&)($\`)($')($x)$";
    var out = RegExp.prototype[Symbol.replace].call(fake, "abcdefg", template) + "|" + fake.lastIndex + "|" + fake.n;
  `);
}, 180000);

it("converts and clamps a program exec's result and rejects what is none", async () => {
  await agrees(`
    function one(o, s, v) {
      try { return RegExp.prototype[Symbol.replace].call(o, s, v); } catch (e) { return e.constructor.name; }
    }
    function answering(result) { return { exec: function () { return result; } }; }
    function show() { return "[" + Array.prototype.join.call(arguments, ",") + "|" + arguments.length + "]"; }
    var out = [
      one(answering({ 0: "x", index: 99, length: 1 }), "abc", "-$'-$\`-"),
      one(answering({ 0: "x", index: -5, length: 0 }), "abc", "-$'-$\`-"),
      one(answering({ 0: "xyzxyz", index: 2, length: 1 }), "abc", "Q"),
      one(answering({ 0: "x", index: NaN, length: 1, groups: null }), "abc", "Q"),
      one(answering({ 0: 5, index: 1, length: 3, 1: null, 2: false, groups: null }), "abc", show),
      one(answering({ 0: "b", index: 1, length: 2 }), "abc", show),
      one(answering(null), "abc", show), one(answering(1), "abc", show), one(3, "abc", show), one({}, "abc", show),
      one(/b/, "abc"), one(/(?<y>b)|(z)/, "abc", "$<y>$<q>$2$1$3"), one(/b/, "abc", "$<y>"),
      one(/\\b/g, "ab cd", "_"), one(/(?:)/gu, "a\\ud83d\\ude00b", "_")
    ].join(";");
  `);
}, 180000);

it("reads in the specification's order", async () => {
  await agrees(`
    var log = "", done = false;
    var match = {
      get length() { log += "L"; return 2; }, get 0() { log += "0"; return ""; }, get index() { log += "i"; return 0; },
      get 1() { log += "1"; return "c"; }, get groups() { log += "G"; return undefined; }
    };
    var regexp = {
      get flags() { log += "f"; return "g"; },
      get lastIndex() { log += "l"; return 0; }, set lastIndex(v) { log += "s" + v; },
      get exec() { log += "e"; return function () { log += "x"; if (done) return null; done = true; return match; }; }
    };
    var subject = { toString: function () { log += "S"; return "ab"; } };
    var template = { toString: function () { log += "R"; return "<$1>"; } };
    var out = RegExp.prototype[Symbol.replace].call(regexp, subject, template) + log;
  `);
}, 180000);

it("reads @@replace off the search of String.prototype.replace in a program that names Symbol", async () => {
  await agrees(`
    var own = {}, re = /a/, none = /a/g;
    own[Symbol.replace] = function (s, r) { return [this === own, s, r].join(); };
    re[Symbol.replace] = function (s, r) { return "own" + s + r; };
    none.exec = function () { return null; };
    var bad = {}, thrown;
    bad[Symbol.replace] = 1;
    try { "abc".replace(bad, "z"); } catch (e) { thrown = e.constructor.name; }
    var out = ["abc".replace(own, "z"), "abc".replace(re, "z"), "abc".replace(none, "z"), thrown,
      "aba".replace(/a/g, "[$&]"), "abc".replace({ toString: function () { return "b"; } }, "P"), "abc".replace("c", "C"),
      "aXa".replace(/a/g, function (m, p, s) { return m + p + s; })].join("|");
  `);
}, 180000);

it("calls a function for a RegExp with a property of its own", async () => {
  await agrees(`
    var re = /(\\d)(?<x>[a-z])?/g;
    re.foo = 1;
    var out = "1a2 3b".replace(re, function () {
      return "<" + [].slice.call(arguments, 0, 5).join(",") + typeof arguments[5] + ">";
    });
  `);
}, 180000);

it("stops at a string replacement of a RegExp with a property of its own where no Symbol is named", async () => {
  await abortsAtRunTime(
    `var re = /b/; re.foo = 1; "abc".replace(re, "x");`,
    runnerOptions(),
    "String.prototype.replace on a RegExp with an own property besides lastIndex",
  );
}, 180000);

it("calls a callable Proxy as the @@replace or @@split method and rejects any other", async () => {
  await agrees(`
    var o = {}, bad = {}, thrown;
    o[Symbol.replace] = new Proxy(function (s, r) { return "P" + s + r + (this === o); }, {});
    o[Symbol.split] = new Proxy(function (s, l) { return "S" + s + l; }, {});
    bad[Symbol.replace] = new Proxy({}, {});
    try { "a".replace(bad, "b"); } catch (e) { thrown = e.constructor.name; }
    var out = "ab".replace(o, "c") + "ab".split(o) + thrown;
  `);
}, 180000);

it("finds a method under a symbol the program computes, and keeps the realm's where it can reach none", async () => {
  await agrees(`
    var name = "rep" + "lace", o = {};
    o[Symbol[name]] = function () { return "own"; };
    var out = "abc".replace(o, "x");
  `);
  await agrees(`
    var s = Symbol("a");
    var out = "axbx".replace(/x/g, "y") + "axbx".replace("x", "y") + "a,b".split(/,/).length + "a-b".split("-").length + typeof s;
  `);
}, 180000);

it("finds a method under a symbol read off Symbol.prototype's constructor", async () => {
  const own = (symbolConstructor: string, method: string, call: string) => `
    var k = ${method}, o = { toString: function () { return "b"; } }, P = Symbol.prototype;
    o[${symbolConstructor}[k]] = function () { return "own"; };
    var out = ${call};
  `;
  const replace = `"rep" + "lace"`;
  await agrees(own("P.constructor", replace, `"abc".replace(o, "x")`));
  await agrees(own("P.constructor", `"spl" + "it"`, `"abc".split(o)`));
  await agrees(own(`Object.getOwnPropertyDescriptor(P, "constructor").value`, replace, `"abc".replace(o, "x")`));
  await agrees(own("Object.create(P).constructor", replace, `"abc".replace(o, "x")`));
}, 180000);

it("never splits past a changed %RegExp%[@@species]", async () => {
  const change = (key: string) => `
    Object.defineProperty(RegExp, ${key}, { value: function () { return /;/y; } });
    var out = "a;b,c;d".split(/,/).length;`;
  const reason = "RegExp.prototype[Symbol.split] with a custom species";
  const aborts = (source: string) => abortsAtRunTime(source, runnerOptions(), reason, freshRealmOut);
  await aborts(change("Symbol.species"));
  await aborts(change('Symbol["species"]'));
  await aborts(change("(function (S) { return S.species; })(Symbol)"));
}, 180000);
