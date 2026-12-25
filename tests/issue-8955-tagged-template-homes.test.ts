// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8955 — a tagged template anywhere in the program: one frozen template object per site, however often it runs
// (GetTemplateObject, §13.2.8.4).
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const AGREEING: readonly (readonly [string, string])[] = [
  [
    "one object for a site in a loop, another for the next site with the same text",
    `var seen = []; function tag(s) { var i = seen.indexOf(s); return i < 0 ? seen.push(s) - 1 : i; }
var out = ""; for (var i = 0; i < 3; i++) out += tag\`a\${i}\`; out += tag\`a\${0}\`;`,
  ],
  [
    "one object for every call of the function that holds the site",
    `function id(s) { return s; } function a() { return id\`same\`; } function b() { return id\`same\`; }
var out = [a() === a(), b() === b(), a() === b()].join();`,
  ],
  [
    "in a script that repeats a `var`, whose later declarations bind nothing",
    `for (var i = 0; i < 2; i++) {} for (var i = 0; i < 2; i++) {} for (var j = 0; j < 2; j++) {} let k = 5; var k2 = 1; var k2 = 2;
function id(s) { return s; } function f() { return id\`x\`; } var out = [i, j, k, k2, f() === f()].join();`,
  ],
  [
    "a site that runs again while its own substitution runs, and a default parameter",
    `function id(s, v) { return [s, v]; } function f(n) { return id\`a\${n ? f(n - 1)[0] : 0}\`; }
function d(x = id\`d\`) { return x[0]; } var r = f(2); var out = [r[0] === r[1], d() === d()].join();`,
  ],
  [
    "one object for every instance's class field",
    "function id(s) { return s; } class A { x = id`f`; } var out = String(new A().x === new A().x);",
  ],
  [
    "one object for every closure made of one function",
    "var id = function (s) { return s; }; var h = [1, 2].map(function () { return function () { return id`q`; }; }); var out = String(h[0]() === h[1]());",
  ],
  [
    "the tag, then the substitutions, then the call, on each run",
    `var log = ""; var o = { get m() { log += "t"; return function (s, v) { log += v; }; } };
for (var i = 0; i < 2; i++) o.m\`\${(log += "s", i)}\`; var out = log;`,
  ],
  [
    "the receiver of a nested member",
    "var o = { p: { k: 2, m: function (s, v) { return this.k * v + s.length; } } }; function f(v) { return o.p.m`a${v}b`; } var out = String(f(3));",
  ],
  [
    "a tag that is the answer of a tagged template",
    "var c = function (s) { return function (u) { return s[0] + u[0]; }; }; function f() { return c`a``b`; } var out = f();",
  ],
  [
    "the object is frozen",
    `"use strict"; function id(s) { return s; } function f() { return id\`x\`; } var out;
try { f()[0] = "y"; } catch (e) { out = e.name + f()[0] + Object.isFrozen(f().raw); }`,
  ],
  [
    "a tag that is no function",
    "var x = 5; function id(s) { return s[0]; } var out = id`a`; try { x`a`; } catch (e) { out += e.name; }",
  ],
  [
    "String.raw in a function, with line ends, bad escapes and conversions in order",
    `var log = ""; function o(k) { log += "e" + k; return { toString: function () { log += "s" + k; return k; } }; }
function f() { return String.raw\`\\u00zz\\n\${o("a")}-\${o("b")}\`; } var out = f() + f() + log;`,
  ],
  [
    "String.raw in a program that writes computed members",
    'var o = {}; var k = "a" + 1; o[k] = String.raw`\\d+(${"a|b"})`; var out = "12a".match(new RegExp(o.a1)).join();',
  ],
];

describe("#8955 tagged templates", () => {
  it.each(AGREEING)(
    "%s",
    async (_, body) => {
      await agreesWithNode(body, true, runnerOptions(), freshRealmOut);
    },
    300_000,
  );
});
