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
      get(/a/, Symbol("b")), Symbol.toStringTag in /a/, /a/.hasOwnProperty(Symbol.species)].join();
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
