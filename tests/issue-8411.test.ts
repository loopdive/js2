// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

const PRELUDE = `
  function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
  function all(it) { var s = "", r; while (!(r = it.next()).done) s += r.value[0] + "@" + r.value.index + ";"; return s; }
`;

it("iterates matches in for-of and through next, and stays done", async () => {
  await agrees(`
    var out = "", it = "aXbX".matchAll(/x/gi);
    for (var m of "a1b22".matchAll(/([a-z])(\\d+)/g)) out += m[0] + "," + m[1] + "," + m[2] + "@" + m.index + ";";
    out += it.next().value.index + "|" + it.next().value.index + "|" + it.next().done + it.next().done;
  `);
}, 600000);

it("copies lastIndex, steps over empty matches and makes a RegExp of another argument", async () => {
  await agrees(`${PRELUDE}
    var re = /a/g;
    re.lastIndex = 1;
    var out = [all("aba".matchAll(re)), re.lastIndex, all("a.b".matchAll(".")), all("undefined".matchAll()),
      all("\\ud83d\\ude00".matchAll(/(?:)/gu)), all("\\ud83d\\ude00".matchAll(/(?:)/g)), all("null".matchAll(null)),
      t(function () { return "a".matchAll(/a/); }),
      t(function () { return String.prototype.matchAll.call(null, /a/g); })].join("|");
  `);
}, 600000);

it("holds @@matchAll and the iterator prototype as the realm's objects", async () => {
  await agrees(`${PRELUDE}
    var f = RegExp.prototype[Symbol.matchAll], once = /b/[Symbol.matchAll]("abb"), P = Object.getPrototypeOf(once);
    var own = {};
    own[Symbol.matchAll] = function (s) { return "own" + s; };
    var out = [f.length, f.name, all(once), P[Symbol.toStringTag], P.next.length, once[Symbol.iterator]() === once,
      "zz".matchAll(own), t(function () { return f.call(1, "a"); }), t(function () { return P.next.call({}); })].join("|");
  `);
}, 600000);

it("makes the matcher by species and reads in the specification's order", async () => {
  await agrees(`
    var log = "", re = /a/g;
    function C(r, f) {
      log += "C" + f;
      return {
        exec: function (s) {
          log += "e" + s;
          if (this.done) return null;
          this.done = 1;
          return { 0: { toString: function () { log += "0"; return ""; } } };
        },
        get lastIndex() { log += "g"; return 3; },
        set lastIndex(v) { log += "s" + v; },
      };
    }
    re.lastIndex = 2;
    re.constructor = {};
    re.constructor[Symbol.species] = C;
    var it = re[Symbol.matchAll]({ toString: function () { log += "S"; return "str"; } });
    var first = it.next(), second = it.next(), out = log + first.done + second.done;
  `);
}, 600000);

it("is not done after an exec that throws", async () => {
  await agrees(`
    var calls = 0, out = "", re = /a/g;
    re.exec = function () { calls++; if (calls === 1) throw new RangeError("x"); return null; };
    re.constructor = {};
    re.constructor[Symbol.species] = function () { return re; };
    var it = re[Symbol.matchAll]("a");
    try { it.next(); } catch (e) { out += e.constructor.name; }
    out += it.next().done + calls;
    out += it.next().done + calls;
  `);
}, 600000);

it("throws where RegExp.prototype has lost @@matchAll", async () => {
  await agrees(`
    var out;
    RegExp.prototype[Symbol.matchAll] = undefined;
    try { "a".matchAll("a"); out = "no"; } catch (e) { out = e.constructor.name; }
  `);
}, 600000);

it("aborts by name where a RegExp literal needs indices", async () => {
  await abortsAtRunTime(
    `"a".matchAll(/a/dg);`,
    runnerOptions(),
    "String.prototype.matchAll in a program whose RegExp literals may need indices",
  );
}, 600000);

it("calls next through Function.prototype.call and rejects what is no RegExp String iterator", async () => {
  await agrees(`
    var it = /a/g[Symbol.matchAll]("aa"), next = Object.getPrototypeOf(it).next, out = next.call(it).value[0];
    var others = [null, true, "", 1, {}];
    for (var i = 0; i < others.length; i++) {
      try { next.call(others[i]); out += "no"; } catch (e) { out += e.constructor.name; }
    }
  `);
}, 600000);
