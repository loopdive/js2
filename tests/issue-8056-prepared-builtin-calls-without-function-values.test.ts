// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8056 — a call of String.prototype.startsWith / endsWith / includes or Array.prototype.reverse in a program that
// creates no function value used to abort at run time (`js.closure.call:N in a program that creates no function
// value`): the realm held none of them, so only a dispatcher could have called them. Each is now a realm algorithm the
// call answers by name. Each program is checked against node (tests/helpers/prepared-node-agreement.ts).
import { describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#8056 — built-in calls in a program without function values agree with node", () => {
  it.each([
    [
      "startsWith / endsWith: positions absent, inside, negative, past the end, NaN, undefined; empty search; typed",
      `var s = "hello world"; var t = "abc";
var out = [s.startsWith("hello"), s.startsWith("world", 6), s.startsWith("hello", -3), s.startsWith("", 99),
  s.startsWith("d", 10), s.startsWith("x"), s.startsWith("hello", NaN), s.startsWith("hello world!"),
  s.endsWith("world"), s.endsWith("hello", 5), s.endsWith("o", 99), s.endsWith("h", -1), s.endsWith("", 0),
  s.endsWith("hello", undefined), s.endsWith("lo w", 7), t.startsWith(t), t.endsWith("bc"), s.startsWith(1)].join();`,
    ],
    [
      "includes: found, missing, from a position, negative and huge positions, empty search, a number search",
      `var s = "abcabc";
var out = [s.includes("ca"), s.includes("x"), s.includes("a", 4), s.includes("a", 3), s.includes("c", -9),
  s.includes("a", 1e10), s.includes(""), s.includes("", 99), "a1b".includes(1), s.includes(undefined)].join();`,
    ],
    [
      "reverse: even and odd lengths, empty, one element, holes, the receiver returned",
      `var a = [1, 2, 3, 4]; var b = [1, 2, 3]; var c = []; var d = ["x"]; var e = [1, , 3, , ];
var r = a.reverse();
b.reverse(); c.reverse(); d.reverse(); e.reverse();
var out = [a.join(), b.join(), c.length, d.join(), e.length, 1 in e, 0 in e, e[1], e[3], r === a].join("|");`,
    ],
    [
      "reverse twice restores the array; an array-like object",
      `var a = []; for (var i = 0; i < 9; i++) a.push(i * 2);
a.reverse(); var once = a[0]; a.reverse();
var o = { 0: "a", 2: "c", length: 3 }; Array.prototype.reverse.call(o);
var out = [once, a.join(), o[0], 1 in o, o[2]].join("|");`,
    ],
    [
      "with function values: a RegExp search is the TypeError, a null receiver too; a reverse through a callback",
      `function te(g) { try { g(); return "none"; } catch (e) { return e instanceof TypeError ? "TE" : "other"; } }
var a = [1, 2, 3];
[0].forEach(function () { a.reverse(); });
var out = te(function () { "a".startsWith(/a/); }) + te(function () { "a".includes(/a/); })
  + te(function () { "a".endsWith(/a/); }) + te(function () { String.prototype.endsWith.call(null, "a"); })
  + "a/a/".includes("/a/") + a.join();`,
    ],
    [
      "reverse on a String: length 2 or more is the TypeError at the first Set, a shorter one answers its wrapper",
      `function te(g) { try { g(); return "none"; } catch (e) { return e instanceof TypeError ? "TE" : "other"; } }
var one = Array.prototype.reverse.call("a"); var none = Array.prototype.reverse.call(new String(""));
var out = te(function () { Array.prototype.reverse.call("ab"); })
  + te(function () { Array.prototype.reverse.call(new String("xyz")); })
  + typeof one + one + typeof none + none.length;`,
    ],
    [
      // The brand test reserves the RegExp storage, which needs the `lastIndex` literal even where no RegExp is made.
      "a program that names RegExp.prototype or RegExp but makes no RegExp: affix and includes on a dynamic string",
      `var p = RegExp.prototype; var q = RegExp; var s = ["xy"][0];
var out = [s.startsWith("x"), s.endsWith("y"), s.includes("z"), typeof p, typeof q].join();`,
    ],
    [
      // IsRegExp (§7.2.8): %RegExp.prototype% itself has the realm's @@match, so it is the TypeError, not a search.
      "%RegExp.prototype% and an heir of it as the search are the TypeError",
      `function te(g) { try { g(); return "none"; } catch (e) { return e instanceof TypeError ? "TE" : "other"; } }
var out = te(function () { "a".includes(Object.getPrototypeOf(/a/)); })
  + te(function () { "a".startsWith(RegExp.prototype); })
  + te(function () { "a".endsWith(Object.create(RegExp.prototype)); });`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);

  // IsRegExp (§7.2.8) reads an object's own @@match first: in a program that names Symbol, any object argument may hold
  // one, so it is the run-time abort, never a string search (which would answer `true` here).
  it(
    "an object argument in a program that names Symbol is not a string search",
    async () => {
      await abortsAtRunTime(
        `var o = {}; o[Symbol.match] = true; o.toString = function () { return "a"; };
var out; try { out = "a".startsWith(o); } catch (e) { out = e instanceof TypeError; }`,
        runnerOptions(),
      );
    },
    SLOW,
  );
});
