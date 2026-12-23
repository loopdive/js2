// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  "var a=new Int8Array([7,8]),s=Symbol('1'),t=Symbol('1');a[s]=43;a[t]=44;var out=[a[1],a[s],a[t],delete a[s],typeof a[s],a[t]].join('|');",
  "var a=new Uint16Array(2),s=Symbol('iterator'),n=0;Object.defineProperty(Uint16Array.prototype,s,{get:function(){n++;return this[0]},set:function(x){n++;this[0]=x}});a[s]=45;var out=[a[s],n,a[0],Object.hasOwn(a,s)].join('|');",
  "var a=new Int32Array(2),s=Symbol('1');Object.defineProperty(Int32Array.prototype,s,{value:9,writable:false});a[s]=8;var out=[a[s],Object.hasOwn(a,s)].join('|');",
])(
  "%s",
  async (source) => {
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  180000,
);
