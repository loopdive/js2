// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it(
  "deletes only the last own index, including the largest valid index",
  () =>
    agrees(`
    var a = new Array(4294967295);
    a["4294967294"] = "last"; a["4294967295"] = "named";
    a.length = 4294967294;
    var out = String(a.length) + ":" + String(a["4294967294"]) + ":" + a["4294967295"];
    a.length = 4294967293;
    out += ":" + String(a.length) + ":" + a["4294967295"];
  `),
  180_000,
);

it(
  "defers writable:false on successful shrink and on a blocked deletion",
  () =>
    agrees(`
    var a = [1,2], b = [3,4], rejected = false;
    Object.defineProperty(a, "length", {value: 1, writable: false});
    Object.defineProperty(b, "1", {configurable: false});
    b.length = 1;
    var out = String(b.length) + ":" + String(b[1]);
    try { Object.defineProperty(b, "length", {value: 1, writable: false}); }
    catch (e) { rejected = e instanceof TypeError; }
    out += ":" + String(a.length) + ":" + String(a[1]) + ":" + String(Object.getOwnPropertyDescriptor(a, "length").writable)
      + ":" + String(rejected) + ":" + String(b.length) + ":" + String(b[1])
      + ":" + String(Object.getOwnPropertyDescriptor(b, "length").writable);
  `),
  180_000,
);

it(
  "leaves inherited indices and getters alone while shortening an array",
  () =>
    agrees(`
    var a = new Array(2), reads = 0;
    Object.defineProperty(Array.prototype, "1", {
      configurable: true, get: function () { reads++; return 17; }
    });
    var out = String(a.length);
    a.length = 1;
    out += ":" + String(reads) + ":" + String(a.length) + ":" + String(a[1]) + ":" + String(reads);
    Object.defineProperty(Array.prototype, "length", {value: 1});
    out += ":" + String(a[1]);
  `),
  180_000,
);

it(
  "honors a replaced pop method and reads the last element only for native pop",
  () =>
    agrees(`
    var a = [1,2], reads = 0;
    var original = a.pop;
    Object.defineProperty(a, "1", {get: function () { reads++; return 13; }, configurable: true});
    a.pop = function () { return this.length + 20; };
    var out = String(a.pop()) + ":" + String(a.length) + ":" + String(reads);
    out += ":" + String(original.call(a)) + ":" + String(a.length) + ":" + String(reads);
  `),
  180_000,
);
