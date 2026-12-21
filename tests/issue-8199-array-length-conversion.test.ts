// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it(
  "compares the unsigned first result to a fresh conversion after method and array mutations",
  () =>
    agrees(`
  var a = [1,2,3], out = "", calls = 0;
  var v = { valueOf:function () {
    calls++;
    a[35] = 9;
    this.valueOf = function () { calls++; return "1"; };
    return 4294967297;
  }};
  Object.defineProperty(a, "length", {value:v});
  out += calls + "|" + a.length + "|" + a[1] + "|" + a[35];
  var i = 0;
  try { Object.defineProperty(a,"length",{value:{valueOf:function(){return ++i;}}}); }
  catch(e) {out += "|" + (e instanceof RangeError);}
  out += "|" + i + "|" + a.length;
`),
  180000,
);

it(
  "observes abrupt completion and reloads writability after both conversions",
  () =>
    agrees(`
  var a = [1,2,3], out = "", i = 0;
  var v = { valueOf:function () { if (++i === 2) throw 17; return -1; }};
  try { Object.defineProperty(a,"length",{value:v}); } catch(e) {out += e;}
  out += "|" + i + "|" + a.length;
  var other = { valueOf:function () {
    out += "v"; Object.defineProperty(a,"length",{writable:false}); return 1;
  }};
  try { Object.defineProperty(a,"length",{value:other}); } catch(e) {out += e instanceof TypeError;}
  out += "|" + a.length;
`),
  180000,
);

it(
  "passes the number hint twice and stops after an abrupt first call",
  () =>
    agrees(`
  var a = [], out = "", v = {};
  v[Symbol.toPrimitive] = function (hint) { out += hint; return 2; };
  Object.defineProperty(a, "length", {value:v});
  out += "|" + a.length;
  v[Symbol.toPrimitive] = function () { out += "x"; throw 8; };
  try { Object.defineProperty(a,"length",{value:v}); } catch (e) {out += e;}
  out += "|" + a.length;
`),
  180000,
);
