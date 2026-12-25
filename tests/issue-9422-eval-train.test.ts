// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9422 — a global function whose key the program uses beside the global object, while a call keeps the built-in's plan;
// and (#9372) `__proto__` in a program that names no built-in that brings Object.prototype's own properties.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each([
  'parseInt = function () { return 7; }; var out = parseInt("12") + "," + (0, parseInt)("9");',
  'var g = globalThis; g.escape = function () { return 7; }; var out = escape("12") + "," + g.escape("12");',
  'this.unescape = function () { return 7; }; var out = this.unescape("12") + "," + typeof unescape;',
  `function has(o, k) { return Object.getOwnPropertyDescriptor(o, k).writable; }
var out = [has(this, "parseInt"), has(this, "escape"), parseInt("3"), escape(" ")].join();`,
  "var o = {}; o.__proto__ = { a: 1 }; var out = String(o.a);",
  "function f() {} f.__proto__ = { a: 1 }; var out = String(f.a);",
  "var n = 0; function f() {} f.__proto__ = { set x(v) { n = v; } }; f.x = 5; var out = String(n);",
  "function f() {} f.__proto__ = null; var out = String(f.call);",
])("agrees with node: %s", (source) => agreesWithNode(source, true, runnerOptions(), freshRealmOut), 120000);
