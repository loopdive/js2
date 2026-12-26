// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

const PRELUDE = `
  function t(f) { try { return f(); } catch (e) { return e.constructor.name; } }
  function show(r) { return r.source + "/" + r.flags; }
  var text = function () { return "b"; };
  var like = { source: "b", flags: "g" }, zero = { toString: text }, bad = {}, plain = { toString: text };
  like[Symbol.match] = true;
  zero[Symbol.match] = 0;
  Object.defineProperty(bad, Symbol.match, { get: function () { throw new RangeError("match"); } });
`;

it("asks @@match of an object before includes, startsWith and endsWith refuse it", async () => {
  await agrees(`${PRELUDE}
    var out = [t(function () { return "abc".includes(like); }), t(function () { return "abc".startsWith(like); }),
      t(function () { return "abc".includes(zero); }), t(function () { return "bbc".startsWith(zero); }),
      t(function () { return "abc".endsWith(bad); }), t(function () { return "abc".includes(plain); }),
      t(function () { return "abc".includes(/b/); }), t(function () { return "abc".includes("b"); })].join("|");
  `);
}, 600000);

it("reads @@match after ToString of the receiver and before that of the search", async () => {
  await agrees(`
    var log = "", search = { toString: function () { log += "s"; return "b"; } };
    Object.defineProperty(search, Symbol.match, { get: function () { log += "m"; } });
    var receiver = { toString: function () { log += "o"; return "abc"; } };
    var out = String.prototype.includes.call(receiver, search) + log;
  `);
}, 600000);

it("constructs a RegExp from a pattern by its @@match and its slots", async () => {
  await agrees(`${PRELUDE}
    var re = /x/gi, off = /b/;
    off[Symbol.match] = false;
    var same = { constructor: RegExp };
    same[Symbol.match] = 1;
    var out = [show(new RegExp(like)), show(new RegExp(like, "i")), show(new RegExp(off, "y")), RegExp(off) === off,
      show(new RegExp(zero)), show(new RegExp(plain)), t(function () { return new RegExp(bad); }), RegExp(same) === same,
      RegExp(re) === re, RegExp(re, "") === re, show(new RegExp(re)), show(new RegExp("a", "g"))].join("|");
  `);
}, 600000);

it("copies a RegExp's slots, not its shadowed source", async () => {
  await agrees(`
    var log = "", re = /q/g;
    Object.defineProperty(re, "source", { get: function () { log += "!"; return "z"; } });
    Object.defineProperty(re, Symbol.match, { get: function () { log += "M"; return 0; } });
    var copy = new RegExp(re), out = copy.test("q") + copy.flags + log;
  `);
}, 600000);

it("reads the @@match of a Proxy by its traps", async () => {
  await agrees(`
    var log = [], out;
    var p = new Proxy({}, { get: function (t, k) { log.push(String(k)); return undefined; } });
    try { "abc".includes(p); } catch (e) { out = e.constructor.name + log.join(); }
  `);
}, 600000);

it("keeps the realm's @@match and @@search in a program that calls Symbol and reaches neither", async () => {
  await agrees(`
    var s = Symbol("a"), thrown = "";
    try { "axbx".includes(/x/); } catch (e) { thrown = e.constructor.name; }
    var out = thrown + "axbx".includes("x") + "axbx".match(/x/g).length + "axbx".search(/x/) + typeof s;
  `);
}, 600000);

it("asks for a @@match the program names through Symbol.prototype's constructor", async () => {
  await agrees(`
    var k = "mat" + "ch", o = { toString: function () { return "b"; } }, out;
    o[Symbol.prototype.constructor[k]] = true;
    try { out = "abc".includes(o); } catch (e) { out = e.constructor.name; }
  `);
}, 600000);
