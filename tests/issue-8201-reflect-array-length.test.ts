// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it(
  "answers false on an incompatible length without losing the two observable conversions",
  () =>
    agrees(`
  var a = [1,2], out = "", calls = 0;
  var v = { valueOf: function () { if (++calls === 2) Object.defineProperty(a,"length",{writable:false}); return 2; }};
  out += Reflect.defineProperty(a,"length",{value:v,writable:true});
  out += "|" + calls + "|" + a.length;
  out += "|" + Reflect.defineProperty(a,"length",{value:2});
  out += "|" + Reflect.defineProperty(a,"length",{value:3});
  out += "|" + Reflect.defineProperty(a,"length",{writable:true});
  out += "|" + Reflect.defineProperty(a,"length",{enumerable:true});
  out += "|" + Reflect.defineProperty(a,"length",{get:function(){return 5;}});
`),
  180000,
);
it(
  "preserves user exceptions and partial deletion on failed shrink",
  () =>
    agrees(`
  var a = [1,2,3], out = "", n=0;
  Object.defineProperty(a,"1",{configurable:false});
  out += Reflect.defineProperty(a,"length",{value:0});
  out += "|" + a.length + "|" + a[2];
  try { Reflect.defineProperty(a,"length",{value:-1}); } catch(e){ out += "|" + (e instanceof RangeError); }
  try { Reflect.defineProperty(a,"length",{get value(){throw 42;}}); } catch(e){out += "|" + e;}
  try { Reflect.defineProperty(a,"length",{value:{valueOf:function(){if(++n===2)throw 71;return 0;}}}); } catch(e){out += "|" + e;}
  out += "|" + n + "|" + a.length;
`),
  180000,
);
