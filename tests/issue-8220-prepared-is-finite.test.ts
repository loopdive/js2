// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  "var out=[isFinite(),isFinite(NaN),isFinite(Infinity),isFinite(-Infinity),isFinite(-0),isFinite(1.7e308),isFinite(null),isFinite(' 12 '),isFinite('1x'),isFinite(true)].join('|');",
  "var out='';function extra(){out+='e';return 0} var v={valueOf:function(){out+='v';return 2}};var b=isFinite(v,extra());out+=String(b);",
  "var out='';try{isFinite(Symbol())}catch(e){out+=String(e instanceof TypeError)}try{isFinite({valueOf:function(){throw 42}})}catch(e){out+=String(e)}",
  "function check(isFinite){return isFinite(12)} var out=check(function(v){return 'local'+v});",
])(
  "matches global isFinite conversion and binding semantics in %s",
  async (source) => {
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  180000,
);
