// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Objects off the usual prototype chain on the Prepared path: a RegExp with another prototype in
// String.prototype.replace, in a program without `Symbol`, and ToPrimitive of an object without Object.prototype.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = { timeout: 60_000 };
const KIND = `function kind(f) { try { return f(); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }`;

it("takes the match and its groups from the subclass's exec", SLOW, () =>
  agreesWithNode(
    `class Fake extends RegExp {
  exec(subject) { var m = ["ab", "a"]; m.index = 0; m.groups = { a: "b" + subject.length }; return m; }
}
var re = new Fake(); var out = ["ab".replace(re, "[$<a>$1$&]"), "abc".replace(re, function () { return arguments.length; })].join();`,
    false,
    runnerOptions(),
  ),
);

it("runs the realm's exec where the subclass has none, once or for every match", SLOW, () =>
  agreesWithNode(
    `class Plain extends RegExp {} class Counting extends RegExp { exec(s) { calls++; return super.exec(s); } }
var calls = 0; var out = ["a1b22".replace(new Plain("\\\\d+"), "<$&>"), "a1b22".replace(new Plain("\\\\d+", "g"), "<$&>"),
  "a1b22".replaceAll(new Counting("(\\\\d)", "g"), "$1$1"), calls].join();`,
    false,
    runnerOptions(),
  ),
);

it("searches for the text of a RegExp that does not inherit @@replace", SLOW, () =>
  agreesWithNode(
    `var re = /b/; Object.setPrototypeOf(re, { toString: function () { return "c"; } }); var out = "abc".replace(re, "-");`,
    false,
    runnerOptions(),
  ),
);

it("takes the exec of a prototype that was put before RegExp.prototype", SLOW, () =>
  agreesWithNode(
    `var p = Object.create(RegExp.prototype); p.exec = function () { return null; };
var re = /a/; Object.setPrototypeOf(re, p);
var out = ["a".replace(re, "Z"), "a".replace(re, function () { return "Z"; })].join();`,
    false,
    runnerOptions(),
  ),
);

it("is a TypeError without the root and the root's text with it", SLOW, () =>
  agreesWithNode(
    `${KIND}
var bare = Object.create(null), under = Object.create(bare), plain = Object.create({});
var out = [bare, under, plain, {}, Object.create([1, 2])].map(function (o) {
  return kind(function () { return "" + o; }) + "/" + kind(function () { return String(o); }) + "/" + kind(function () { return +o; }); }).join();`,
    false,
    runnerOptions(),
  ),
);

it("goes on to valueOf where only toString is absent", SLOW, () =>
  agreesWithNode(
    `${KIND}
var bare = Object.create(null); bare.valueOf = function () { return 7; }; var literal = { __proto__: null };
var out = [String(bare), bare + 1, kind(function () { return [].flat(Object.create(null)).length; }), kind(function () { return literal + ""; })].join();`,
    false,
    runnerOptions(),
  ),
);

it("answers for a chain through a proxy", SLOW, () =>
  agreesWithNode(
    `${KIND}
var over = Object.create(new Proxy({}, {})), none = Object.create(new Proxy(Object.create(null), {}));
var out = [kind(function () { return "" + over; }), kind(function () { return "" + none; })].join();`,
    false,
    runnerOptions(),
  ),
);

it("is a TypeError once setPrototypeOf took the root away", SLOW, () =>
  agreesWithNode(
    `${KIND}
var set = Reflect.setPrototypeOf, n = { a: 1 }, m = { a: 1 }; set(n, null); Object.setPrototypeOf(m, null);
var out = [kind(function () { return n + ""; }), kind(function () { return m + ""; })].join();`,
    false,
    runnerOptions(),
  ),
);
