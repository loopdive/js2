// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9600 — the calls of a built-in's method, and the reads and writes of a member, share one function per name where a
// program uses the name often. The answers are checked against node in a fresh realm
// (tests/helpers/prepared-node-agreement.ts); the sharing is read from the emitted module.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const SLOW = 300_000;
/** Reads that make a program use `name` often. */
const often = (name: string) =>
  `function often_${name}(o) { return [${Array(8).fill(`typeof o.${name}`).join(", ")}].length; }\n`;
const TRIED = `function tried(f, o) { try { return String(f(o)); } catch (e) { return e.name + ": " + e.message; } }\n`;
const PROXY = `var log = [];
var proxy = new Proxy({ foo: 7 }, {
  get: function (t, k, r) { log.push("get " + String(k)); return Reflect.get(t, k, r); },
  set: function (t, k, v, r) { log.push("set " + String(k)); return v !== "refused" && Reflect.set(t, k, v, r); },
});
`;

async function sharedCalls(source: string, name: string) {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const wat = result.wat!;
  return watCallTargets(wat, watFunction(wat, name)).filter((target) => target.startsWith("__call:"));
}

describe("#9600 a named access of a name the program uses often", () => {
  it.each([
    [
      "a method of strings, arrays, TypedArrays and of the program's own objects",
      `${often("slice")}${TRIED}
function Own() { this.n = 1; }
Own.prototype.slice = function (a, b) { return "own" + this.n + a + b; };
function cut(o) { return o.slice(1, 3); }
var values = ["hello", [1, 2, 3, 4], new Uint8Array([5, 6, 7, 8]), new Own(), { slice: function () { return this === values[4]; } }];
var out = values.map(function (o) { return tried(cut, o); }).join("|");
out += "|" + tried(cut, {}).split(":")[0] + "|" + tried(cut, null).split(":")[0] + often_slice("");`,
    ],
    [
      "a method the program replaces, and one with fewer and more arguments than the built-in takes",
      `${often("concat")}
function join1(o, a) { return o.concat(a); }
function join0(o) { return o.concat(); }
function join3(o, a, b, c) { return o.concat(a, b, c); }
var before = [join0([1]), join1([1], [2, 3]), join3("a", 1, null, "d"), join3([1], 2, [3], 4)].join("|");
Array.prototype.concat = function () { return "replaced" + arguments.length; };
var out = [before, join0([1]), join1([1], 2), join3("a", 1, 2, 3), often_concat([])].join("|");`,
    ],
    [
      "a callback's receiver, order and error through a shared call",
      `${often("map")}${TRIED}
function each(o) { return o.map(function (v, i) { if (v === 9) throw new RangeError("nine at " + i); return v * 2; }); }
var out = [tried(each, [1, 2, 3]), tried(each, [1, 9]), tried(each, { map: function (f) { return f(4, 0); } }), often_map([])].join("|");`,
    ],
    [
      "a read off a proxy and every other kind of receiver",
      `${PROXY}${often("foo")}${TRIED}
function read(o) { return o.foo; }
function f() {}
f.foo = "of f";
var inherits = Object.create({ get foo() { return "got " + (this === inherits); } });
var values = [{ foo: 1 }, {}, inherits, proxy, f, [1], "text", 5, true, Symbol("s"), null, undefined, new Error("e")];
Number.prototype.foo = "of numbers";
var out = values.map(function (o) { return tried(read, o); }).join("|") + often_foo(proxy) + log.join();`,
    ],
    [
      "a read and a write through a proxy that became a prototype later",
      `${PROXY}${often("foo")}
function read(o) { return o.foo; }
function write(o, v) { "use strict"; o.foo = v; return o.foo; }
var child = Object.setPrototypeOf({}, proxy), grandchild = Object.setPrototypeOf({}, child);
var out = [read(child), read(grandchild), write(child, 8), read(child), often_foo(child)].join() + log.join();`,
    ],
    [
      "a read and a write through a proxy that a literal or a class was linked to when it was made",
      `${PROXY}${often("foo")}
function read(o) { return o.foo; }
function write(o, v) { "use strict"; o.foo = v; return o.foo; }
function F() {}
F.prototype = proxy;
class B extends F {}
var out = [{ __proto__: proxy, a: 1 }, B.prototype, new B(), { foo: 1 }].map(function (o) {
  return [read(o), write(o, 8), read(o), often_foo(o)].join();
}).join("|") + log.join();`,
    ],
    [
      "a write to a proxy and every other kind of receiver, in sloppy and in strict code",
      `${PROXY}${often("foo")}
function sloppy(o, v) { o.foo = v; return o.foo; }
function strict(o, v) { "use strict"; o.foo = v; return o.foo; }
function f() {}
var setter = { set foo(v) { this.kept = v; }, get foo() { return "kept " + this.kept; } };
var values = [{ foo: 1 }, {}, setter, proxy, f, [1], "text", 5, null, undefined, Object.freeze({ foo: 2 })];
function tries(write, o, v) { try { return String(write(o, v)); } catch (e) { return e.name; } }
var out = values.map(function (o) { return tries(sloppy, o, 3) + "," + tries(strict, o, 4); }).join("|");
out += tries(sloppy, proxy, "refused") + tries(strict, proxy, "refused") + often_foo({}) + log.join();`,
    ],
  ])("%s", (_, source) => agreesWithNode(source, true, runnerOptions(), freshRealmOut), SLOW);

  it(
    "shares a method's calls from the second on",
    async () => {
      const cut = `function cut(o) { return o.slice(1); }\nvar out = String(cut([1, 2])) + cut({ slice: String });`;
      expect(await sharedCalls(cut, "cut")).toEqual([]);
      expect(await sharedCalls(`function rest(o) { return o.slice(2); }\nrest("ab");\n${cut}`, "cut")).toEqual([
        "__call:1:slice",
      ]);
      const has = `function has(o) { return o.has(1); }\nvar out = String(has(new Set([1]))) + has(new Map());`;
      expect(await sharedCalls(`function also(o) { return o.has(2); }\nalso(new Set());\n${has}`, "has")).toEqual([]);
    },
    SLOW,
  );
});
