// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions, abortBodies } from "./helpers/prepared-node-agreement.js";
afterEach(() => vi.restoreAllMocks());
it.each([
  ["direct", "x"],
  ["array", "[x]"],
  ["ordered", "[o.x, x, out+='bad']"],
])(
  "throws on the lexical head read in %s",
  (_, rhs) =>
    agreesWithNode(
      `
var out = "";
function g(x,o){for(${rhs === "x" ? "let" : "const"} x of ${rhs}) out+="bad";}
try{g([1],{get x(){out+="first";return 1;}});}catch(e){out+=e instanceof ReferenceError;}
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
it(
  "distinguishes captured head, iteration and outer bindings",
  () =>
    agreesWithNode(
      `
let x="outside";
var a,b,c,out="";
for(let [x,y=a=function(){return x;}] of (b=function(){typeof x;},[["one"],["two"]])) {
 if(x==="one") c=function(){return x;};
}
try{b();}catch(e){out+=e instanceof ReferenceError;}
out+="|"+x+"|"+a()+"|"+c();
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
it.each([
  "for(let [x=x] of [[]]){}",
  "for(let [y=x,x] of [[]]){}",
  "for(let [NaN=NaN] of (f=function(){return NaN;}, [[]])){}",
  "for(let {NaN=NaN} of (f=()=>NaN,[{}])){}",
  "for(let [[NaN=NaN]] of (f=()=>NaN,[[[]]])){}",
])(
  "keeps refusal for %s",
  async (stmt) => {
    const bodies = await abortBodies("var f; function g(x){" + stmt + "} var out=g(1);", runnerOptions());
    expect(bodies).toEqual([expect.stringContaining("loop head default may observe an uninitialized binding")]);
  },
  180000,
);
it(
  "keeps a deferred arrow read in the uninitialized environment",
  () =>
    agreesWithNode(
      `
var f,out="";
for(let x of (f=()=>x,[1])) out+=x;
try{f();}catch(e){out+=e instanceof ReferenceError;}
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
it(
  "does not mistake a property name for a pending binding",
  () =>
    agreesWithNode(
      `
function g(x,o){for(let [x=o.x] of [[]]) return x;}
var out=String(g(3,{x:7}));
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
