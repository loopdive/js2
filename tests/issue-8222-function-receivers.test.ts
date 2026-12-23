// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  "var out=String((function(){return this===globalThis}).call(null));",
  "var out=(function(x){return typeof this+this.valueOf()+x}).apply('s',[3]);",
  "var out=(function(){'use strict';return typeof this+this}).call(42);",
  "var out='';try{(function(){out+='wrong'}).apply(null,{get length(){out+='length';throw 9}})}catch(e){out+=e}",
  "var out='';function arg(){out+='a';return 1} (function(v){out+='b'+this.x+v}).call({x:2},arg());",
])(
  "dispatches the method on a function receiver in %s",
  async (source) => {
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  180000,
);
