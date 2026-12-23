// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions, freshRealmOut } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("holds @@match and @@search as named functions of RegExp.prototype", async () => {
  await agrees(`
    var p = RegExp.prototype, m = p[Symbol.match], s = p[Symbol.search];
    var d = Object.getOwnPropertyDescriptor(p, Symbol.search);
    var out = [m.name, m.length, s.name, s.length, typeof m, d.writable, d.enumerable, d.configurable].join("|");
  `);
}, 180000);

it("matches once from lastIndex and collects every match of a global RegExp", async () => {
  await agrees(`
    var one = /b(c)/[Symbol.match]("abcbc"), sticky = /b/y, all = /b./g;
    all.lastIndex = 3;
    var every = all[Symbol.match]("abcbd");
    var out = [one.length, one[0], one[1], one.index, sticky[Symbol.match]("ab"), every.join(","), all.lastIndex,
      /x/g[Symbol.match]("abc")].join("|");
  `);
}, 180000);

it("searches without moving lastIndex and answers -1 on a miss", async () => {
  await agrees(`
    var rx = /c/g;
    rx.lastIndex = 2;
    var found = rx[Symbol.search]("abcabc");
    var out = [found, rx.lastIndex, /x/[Symbol.search]("abc"), /b/y[Symbol.search]("abc")].join("|");
  `);
}, 180000);

it("converts the argument after checking the receiver and rejects a receiver that is no object", async () => {
  await agrees(`
    var trace = "", match = RegExp.prototype[Symbol.match], search = RegExp.prototype[Symbol.search];
    var text = { toString: function () { trace += "S"; return "abc"; } };
    try { match.call(1, text); } catch (e) { trace += e instanceof TypeError ? "T" : "!"; }
    try { search.call("b", text); } catch (e) { trace += e instanceof TypeError ? "T" : "!"; }
    try { search.call({}, text); } catch (e) { trace += e instanceof TypeError ? "E" : "!"; }
    var out = trace + "|" + search.call(/c/, text) + "|" + match.call(/b/, text)[0] + "|" + trace;
  `);
}, 180000);

it("runs a program's own exec and reads its result's index", async () => {
  await agrees(`
    var trace = "";
    var fake = { lastIndex: 7, exec: function (s) { trace += "x" + this.lastIndex + s; return { index: 3, 0: "hit" }; } };
    var index = RegExp.prototype[Symbol.search].call(fake, "abc");
    var bad = "";
    try { RegExp.prototype[Symbol.match].call({ exec: function () { return 1; } }, "a"); } catch (e) { bad = e instanceof TypeError; }
    var out = [index, trace, fake.lastIndex, bad].join("|");
  `);
}, 180000);

it("advances lastIndex past an empty match of a program's own global exec", async () => {
  await agrees(`
    var calls = 0;
    var global = { flags: "g", lastIndex: 0, exec: function () {
      calls++;
      if (calls === 1) return { 0: "a" };
      if (calls === 2) return { 0: "" };
      return null;
    } };
    var all = RegExp.prototype[Symbol.match].call(global, "abc");
    var out = [all.length, all[0], all[1] === "", global.lastIndex, calls].join("|");
  `);
}, 180000);

it("calls a Proxy of a function that is the RegExp's exec, and no Proxy of anything else", async () => {
  await agrees(`
    var own = new Proxy(function (s) { return { index: 40, 0: this.source + s }; }, {});
    var trapped = new Proxy(function () {}, { apply: function (f, self, args) { return { index: args.length, 0: "t" }; } });
    var none = new Proxy(function () { return null; }, {});
    var re = /b/;
    re.exec = own;
    var first = [re[Symbol.search]("ab"), re[Symbol.match]("ab")[0]].join();
    re.exec = trapped;
    var second = [re[Symbol.search]("ab"), re[Symbol.match]("ab")[0], re.test("x")].join();
    re.exec = none;
    var third = [re[Symbol.search]("ab"), re.test("ab")].join();
    re.exec = new Proxy({}, {});
    var out = [first, second, third, re[Symbol.search]("ab"), re.test("ab")].join("|");
  `);
}, 180000);

it("aborts by name where a RegExp or an exec result is itself a Proxy", async () => {
  await abortsAtRunTime(
    `RegExp.prototype[Symbol.search].call(new Proxy({ exec: function () { return null; } }, {}), "ab");`,
    runnerOptions(),
    "RegExp.prototype[Symbol.search] on a Proxy",
  );
  await abortsAtRunTime(
    `var re = /b/; re.exec = function () { return new Proxy({ index: 4 }, {}); }; re[Symbol.search]("ab");`,
    runnerOptions(),
    "RegExpExec with a Proxy as its result",
  );
}, 180000);

it("answers the methods through an escaped Symbol, whose names the source does not spell", async () => {
  await agrees(`
    var S = Symbol, out = /b/[S["sea" + "rch"]]("ab") + "|" + /b/[S["mat" + "ch"]]("ab")[0];
  `);
}, 180000);
