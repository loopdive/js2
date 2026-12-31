// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9496 — a read of a literal key in a wide record remembers the slot of the key. Every row reads one key at one
// place from objects that hold it in different slots, or that stop being records, and is checked against node.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { BACKENDS } from "./helpers/neutral-programs.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

// 128 written names give a strict program receiver layouts, and constructors chosen at run time make wide records.
const names = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
const PROGRAM = `"use strict";
(function (o) { ${names} delete o.wide0; })({});
var out = "";
function put(v) { out += String(v) + ";"; }
function held(f) { return f; }
function AB() { this.a = 1; this.b = 2; }
function BA() { this.b = 3; this.a = 4; }
function B() { this.b = 5; }
B.prototype.a = "inherited";
var makers = [AB, BA, B];
function make(i) { return new (makers[i])(); }
var readA = held(function (o) { return o.a; }), readB = held(function (o) { return o.b; });
function both(o) { put(readA(o) + "," + readB(o)); }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "the slot of a key differs by constructor, and the key can be inherited or added late",
    `for (var i = 0; i < 12; i++) both(make(i % 3));
for (var i = 0; i < 6; i++) { var o = make(2); if (i % 2) o.z = 9; o.a = i; both(o); both(make(i % 3)); }`,
  ],
  [
    "a shorter shape than the remembered one",
    `function Late() { this.x = 1; this.y = 2; this.a = 3; } makers.push(Late, function Empty() {});
for (var i = 0; i < 10; i++) both(make(i % 5));`,
  ],
  [
    "a key is deleted, frozen or becomes an accessor behind the remembered shape",
    `var o = make(0); both(o); delete o.a; both(o); both(make(0)); o.a = 6; both(o);
o = make(0); Object.freeze(o); both(o); o = make(0); Object.preventExtensions(o); both(o);
o = make(0); Object.defineProperty(o, "a", { get: function () { return "got" + this.b; } }); both(o); both(make(0));`,
  ],
  [
    "values that are no records are read at the same place",
    `var others = [{ a: 1 }, [7], "text", 5, true, function a() {}, new Map(), Object.create(make(0)), new Proxy(make(0), {})];
for (var i = 0; i < others.length; i++) { both(others[i]); both(make(0)); }
[null, undefined].forEach(function (v) { try { readA(v); } catch (e) { put(e.name); } });`,
  ],
  [
    "a key is read, called and written in one expression",
    `function M(n) { this.n = n; this.run = function (k) { return this.n + k; }; } makers.push(M);
for (var i = 0; i < 4; i++) { var o = new (makers[3])(i); put(o.run(1)); o.n += 2; put(o.n); o.n++; put(o.run(o.n)); }`,
  ],
  [
    "objects that are no records, and have records as prototypes",
    `for (var i = 0; i < 6; i++) { var o = { c: i }; Object.setPrototypeOf(o, make(i % 3)); both(o); var list = [i]; Object.setPrototypeOf(list, make(i % 3)); both(list); }
var chain = AB; for (var i = 0; i < 7; i++) { chain = (function (Up) { function L() { Up.call(this); this.l = 1; } L.prototype = Object.create(Up.prototype); return L; })(chain); makers.push(chain); }
for (var i = 3; i < 10; i++) { both(make(i)); var o = {}; Object.setPrototypeOf(o, make(i)); both(o); }`,
  ],
  [
    "arrays are pushed and popped beside records",
    `make(0); var list = []; for (var i = 0; i < 5; i++) { list.push(make(i % 3)); put(list.length); } both(list.pop()); both(list[1]); put(list.length);`,
  ],
  [
    "a key that a parameter brings",
    `var pick = held(function (o, k) { if (k === undefined) k = "a"; return o[k]; });
for (var i = 0; i < 6; i++) put(pick(make(i % 3)) + "," + pick(make(i % 3), "b") + "," + pick(make(i % 3), "none"));`,
  ],
];

describe("#9496 reads of literal keys by shape", () => {
  it.each(BACKENDS)(
    "keeps the matched row in range across growth, fills and materialization on %s",
    async (backend) => {
      // More fields than fixed slots, in opposite orders and with shorter intervening shapes.
      const fields = Array.from({ length: 37 }, (_, i) => `p${i}`);
      const assign = (keys: string[]) => keys.map((k, i) => `this.${k} = ${i};`).join(" ");
      const visit = fields.map((k) => `put(o.${k}); o.${k} = i; put(o.${k});`).join(" ");
      const source =
        PROGRAM +
        `
      function Long() { ${assign(fields)} }
      function Reverse() { ${assign([...fields].reverse())} }
      function Short() { ${assign(fields.slice(0, 5))} }
      makers = [Long,Short,Reverse];
      function visit(o,i){ ${visit} }
      for (var i=0;i<15;i++) {
        var o=make(i%3);
        visit(o,i);
        if (i%2) {
          delete o.p28;
          Object.defineProperty(o,"p29",{get:function(){return this.p30;},set:function(v){this.p30=v+9;}});
          visit(o,i+1);
        }
      }`;
      await agreesWithNode(source, false, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    },
    SLOW,
  );

  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "only a program with wide records holds the readers",
    async () => {
      const holds = async (source: string) => {
        const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
        expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
        return watFunctionNames(result.wat!).includes("__read_wide_key");
      };
      expect(await holds(`${PROGRAM} both(make(0));`)).toBe(true);
      expect(await holds(`${PROGRAM.replace(names, "")} both(make(0));`)).toBe(false);
    },
    SLOW,
  );
});
