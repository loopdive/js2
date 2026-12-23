// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  "var out='';var x={valueOf:function(){throw 42}};out+=Number.isFinite(x);out+=Number.isNaN(Symbol());out+=Number.isInteger(new Number(1));out+=Number.isSafeInteger('1');",
  "var out='';function check(x){out+=Number.isFinite(x)+'/'+Number.isInteger(x)+'/'+Number.isSafeInteger(x)+'/'+Number.isNaN(x)+'|'}check(-0);check(NaN);check(Infinity);check(-Infinity);check(2.5);check(9007199254740991);check(-9007199254740992);check(1.7e308);",
  "var a=Number.isFinite,b=Number.isNaN,c=Number.isInteger,d=Number.isSafeInteger;var out='';out+=a(1);out+=b(NaN);out+=c(0.5);out+=d(2);out+=a();out+=c.call(null,2);",
  "var out='';function side(){out+='!';return 0}out+=String(Number.isFinite(1,side()));out+=Number.isNaN();",
  "var out='';var N=Number,original=N.isNaN;N.isNaN=function(){return 7};out+=Number.isNaN(1);out+=original(NaN);out+=delete N.isNaN;out+=typeof Number.isNaN;",
])(
  "matches Number predicate semantics in %s",
  async (source) => {
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  180000,
);
