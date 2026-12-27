// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10204 — a read of a literal key remembers the last object that is no wide record, and the entry of the key there. Every
// row changes the object, its table or its entry behind the memory, and is checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const names = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
const PROGRAM = `"use strict";
(function (o) { ${names} delete o.wide0; })({});
var out = "";
function put(v) { out += String(v) + ";"; }
function held(f) { return f; }
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
function AB() { this.next = 1; this.b = 2; }
var makers = [AB];
function make() { return new (makers[0])(); }
function scanner(from) { var at = from; return { next: function () { return ++at; }, at: from, text: "t" + from }; }
var next = held(function (o) { return o.next; }), at = held(function (o) { return o.at; });
function read(o) { put(typeof next(o) + at(o)); put(typeof next(o) + at(o)); }
var s = scanner(3), t = scanner(4);
read(s); read(t); read(s); read(make());
`;
const ROWS: readonly (readonly [string, string])[] = [
  ["calls keep their own state", `for (var i = 0; i < 6; i++) put((i % 3 ? s : t).next() + ":" + (i % 2 ? s : t).at);`],
  [
    "the value changes, also to null and undefined",
    `[7, null, undefined, "x", s].forEach(function (v) { s.at = v; put(at(s) === v); put(at(s) === at(t)); }); s.next = 5; read(s); read(t);`,
  ],
  [
    "the key is deleted and comes back",
    `delete s.at; read(s); read(s); s.at = 9; read(s); delete s.at; s.other = 1; s.more = 2; s.at = 10; read(s);
for (var i = 0; i < 40; i++) { delete s.at; if (i % 3) s["k" + i] = i; put(at(s)); s.at = i; put(at(s)); }`,
  ],
  [
    "the table grows",
    `for (var i = 0; i < 100; i++) { s["k" + i] = i; if (i % 9 === 0) { read(s); s.at = i; } } read(s); put(Object.keys(s).length);`,
  ],
  [
    "the key becomes an accessor and data again",
    `Object.defineProperty(s, "at", { get: function () { return "got" + this.text; }, configurable: true }); read(s); read(t);
Object.defineProperty(s, "at", { value: "back", writable: false, configurable: true }); read(s); put(attempt(function () { s.at = 1; })); read(s);`,
  ],
  [
    "the prototype holds the key",
    `delete s.at; Object.setPrototypeOf(s, { at: "above" }); read(s); s.at = "own"; read(s); delete s.at; read(s);
var child = Object.create(t); read(child); t.at = 44; read(child); child.at = 45; read(child); read(t);`,
  ],
  [
    "frozen, sealed and copied",
    `Object.freeze(s); read(s); put(attempt(function () { s.at = 1; })); read(s); Object.seal(t); t.at = 5; read(t);
var copy = Object.assign({}, t); read(copy); copy.at = 6; read(copy); read(t); var spread = { ...t, at: 7 }; read(spread); read(t);`,
  ],
  [
    "functions, arrays, records and values that are no objects",
    `function F() {} F.at = 1; F.next = put; read(F); F.at = 2; read(F); delete F.at; read(F); class C { static at = 3; static next() {} } read(C);
var list = [1]; read(list); list.at = 4; list.next = 5; read(list); delete list.next; read(list); read(make()); read("text"); read(5); read(new Map());
read(new Proxy(s, { get: function (o, k) { return "trap" + String(k); } })); read(s);
[null, undefined].forEach(function (v) { put(attempt(function () { return at(v); })); });`,
  ],
  [
    "an object with a table is the arguments, a namespace or a regular expression",
    `(function (a) { arguments.at = a; read(arguments); arguments.at = 2; read(arguments); })(1); read(Math); read(JSON); Math.at = 1; read(Math); delete Math.at; read(Math);
var r = /a/; r.at = 1; read(r); r.at = 2; read(r); read(new Date(0)); var w = new String("ab"); w.at = 8; read(w);`,
  ],
];

describe("#10204 reads of a literal key from one object", () => {
  for (const [name, rest] of ROWS)
    it(name, () => agreesWithNode(PROGRAM + rest, false, runnerOptions(), freshRealmOut), SLOW);

  it(
    "the reader compares the object with the remembered one",
    async () => {
      const result = await compileAfterRpc(PROGRAM, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
      const reader = result.wat!.split("(func $__read_wide_key ")[1]!.split("\n  (func ")[0]!;
      const holder =
        result
          .wat!.match(/\(type \$\$WidePlace .*/)![0]
          .split("(field ")
          .findIndex((field) => /^\$holder /.test(field)) - 1;
      expect(reader).toMatch(new RegExp(`struct\\.get \\d+ ${holder}\\s+ref\\.eq`));
    },
    SLOW,
  );
});
