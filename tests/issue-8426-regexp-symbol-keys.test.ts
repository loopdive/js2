// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("converts a RegExp in a program that uses Symbol", async () => {
  await agrees(`
    var s = Symbol("a");
    var out = String(/a/g) + ("" + /b/i) + \`\${/c/}\` + [/d/] + ({ "/e/": 1 })[/e/];
  `);
}, 180000);

it("reads a Symbol the prototype does not own as a miss and one it owns as its method", async () => {
  await agrees(`
    var get = function (r, key) { return typeof r[key]; };
    var out = [get(/a/, Symbol.toPrimitive), get(RegExp.prototype, Symbol.iterator), get(/a/, Symbol.split),
      get(/a/, Symbol("b")), Symbol.toStringTag in /a/, /a/.hasOwnProperty(Symbol.species),
      String(/a/[Symbol.toPrimitive])].join();
  `);
}, 180000);

it("honours a program's own Symbol properties on a RegExp and its prototype", async () => {
  await agrees(`
    var r = /a/, out;
    r[Symbol.toPrimitive] = function (hint) { return hint; };
    out = String(r) + (r + "");
    RegExp.prototype[Symbol.toPrimitive] = function () { return "P"; };
    out += /b/;
    delete r[Symbol.toPrimitive];
    out += r;
    delete RegExp.prototype[Symbol.toPrimitive];
    out += r;
    r[Symbol.isConcatSpreadable] = true;
    r.length = 1;
    r[0] = "z";
    out += [].concat(r).join();
  `);
}, 180000);

it("asks a Proxy as an Array's constructor for its species", async () => {
  await agrees(`
    class A {}
    var keys = [], a = [1];
    a.constructor = new Proxy(A, { get: function (t, k, r) { keys.push(typeof k); return Reflect.get(t, k, r); } });
    var out = [a.concat([2]).length, a.slice(0).length, keys.join()].join();
  `);
}, 180000);

it("compiles a Symbol-keyed function that writes this, also from a function in it", async () => {
  await agrees(`
    var c = {}, d = {};
    c[Symbol.iterator] = function () { this.e = 1; };
    d[Symbol.iterator] = function () { return { m: function () { this.x = 1; return this.x; } }; };
    c[Symbol.iterator]();
    var out = [c.e, d[Symbol.iterator]().m()].join();
  `);
}, 180000);
