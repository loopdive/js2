// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9525 — an assignment of a literal key in a wide record remembers the slot of the key, and the constructor's next key
// needs no search. Every row writes one key at one place to objects that hold it in different slots, lack it, or no
// longer take it, and is checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

// 128 written names give a strict program receiver layouts, and constructors chosen at run time make wide records.
const names = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
const PROGRAM = `"use strict";
(function (o) { ${names} delete o.wide0; })({});
var out = "", log = 0;
function put(v) { out += String(v) + ";"; }
function held(f) { return f; }
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
function AB() { this.a = 1; this.b = 2; }
function BA() { this.b = 3; this.a = 4; }
function B() { this.b = 5; }
var makers = [AB, BA, B];
function make(i) { return new (makers[i])(); }
function show(o) { var s = []; for (var k in o) s.push(k + "=" + o[k]); put(s.join()); }
var setA = held(function (o, v) { o.a = v; return o.a; }), setZ = held(function (o, v) { o.z = v; return o.z; });
function a(o, v) { put(attempt(function () { return setA(o, v); })); show(o); }
function z(o, v) { put(attempt(function () { return setZ(o, v); })); show(o); }
for (var i = 0; i < 9; i++) { a(make(i % 3), i); z(make(i % 3), i); }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "an object no longer takes the key at the remembered slot",
    `a(Object.freeze(make(0)), 7); a(Object.seal(make(0)), 8); a(Object.preventExtensions(make(0)), 9);
z(Object.freeze(make(0)), 7); z(Object.seal(make(0)), 8); z(Object.preventExtensions(make(0)), 9);
var o = make(0); Object.defineProperty(o, "a", { writable: false }); a(o, 1);
o = make(0); Object.defineProperty(o, "a", { set: function (v) { log = v; }, get: function () { return -log; } }); a(o, 5); put(log);
o = make(0); delete o.a; a(o, 6); a(make(0), 7);`,
  ],
  [
    "a prototype gets a setter, a constant or a value for a key that objects added before",
    `var key = { set: function (v) { log = v; }, get: function () { return "got" + log; }, configurable: true };
Object.defineProperty(AB.prototype, "z", key); z(make(0), 21); z(make(1), 22);
Object.defineProperty(AB.prototype, "z", { value: "const", writable: false, configurable: true }); z(make(0), 5);
Object.defineProperty(AB.prototype, "z", { value: "base", writable: true, configurable: true }); z(make(0), 6);
delete AB.prototype.z; z(make(0), 7);
Object.defineProperty(Object.prototype, "z", key); z(make(0), 8); delete Object.prototype.z; z(make(0), 9);`,
  ],
  [
    "a prototype of the prototype changes",
    `Object.setPrototypeOf(AB.prototype, { set z(v) { log = v + 200; } }); z(make(0), 4); put(log);
Object.setPrototypeOf(AB.prototype, null); z(make(0), 5);
var o = make(0); Object.setPrototypeOf(o, { set z(v) { log = v; } }); z(o, 6); put(log);
o = make(1); Object.setPrototypeOf(o, null); z(o, 7);`,
  ],
  [
    "values that are no records are written at the same place",
    `var others = [{ a: 1 }, { b: 1 }, Object.create(make(0)), new Map()];
for (var i = 0; i < others.length; i++) { a(others[i], i); z(others[i], i); a(make(i % 3), i); }
["text", 5, true, null, undefined].forEach(function (v) { put(attempt(function () { return setA(v, 1); })); });`,
  ],
  [
    "a value of every kind, and more keys than a new object has room for",
    `[undefined, null, 1.5, -0, "text", make(0), a].forEach(function (v) { var o = make(0); o.a = v; o.z = v; put(o.a === v && o.z === v); });
var many = held(function (o) { ${Array.from({ length: 24 }, (_, i) => `o.m${i} = ${i};`).join(" ")} return o; });
for (var i = 0; i < 6; i++) show(many(make(i % 3)));`,
  ],
  [
    "assignments inside of expressions and through a parameter's key",
    `var o = make(1); put(o.z = o.a = 5); o.a += 2; o.a++; o.z ||= 9; o.y ??= o.a; show(o);
var write = held(function (o, k, v) { if (k === undefined) k = "a"; o[k] = v; });
for (var i = 0; i < 3; i++) { o = make(i); write(o, undefined, i); write(o, "b", 7); write(o, "other", 8); show(o); }`,
  ],
];

describe("#9525 assignments of literal keys by shape", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "constructors use the writer, in programs with wide records only",
    async () => {
      const writesOf = async (source: string) => {
        const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
        expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
        const functions = watFunctionNames(result.wat!);
        const calls = [...watFunction(result.wat!, "AB").matchAll(/call (\d+)/g)].map(
          ([, index]) => functions[+index!],
        );
        return calls.filter((name) => name?.startsWith("__write_") || name?.endsWith("js.object.set"));
      };
      // The keys that a program names most have a field of their own (#9685), whose writer goes on in `__write_wide_key`.
      const writer = expect.stringMatching(/^__write_(wide_key|fixed_field_\d+)$/);
      expect(await writesOf(PROGRAM)).toEqual([writer, writer]);
      expect(await writesOf(PROGRAM.replace(names, ""))).not.toContainEqual(writer);
    },
    SLOW,
  );
});
