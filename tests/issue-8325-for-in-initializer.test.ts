// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import {
  abortBodies,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";
afterEach(() => vi.restoreAllMocks());

it(
  "initializes once before the receiver, even when no key is visited",
  () =>
    agreesWithNode(
      `
var out="";
function f(o){
 var n=0;
 for(var key=(++n,"seed") in (out+=key,o)) out+=":"+key;
 out+="|"+key+"|"+n+";";
}
f({}); f({a:1,b:2}); f(null);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "preserves abrupt evaluation order and the previous value",
  () =>
    agreesWithNode(
      `
var out="";
function fail(){out+="throw";throw 5;}
function f(){
 var key="old";
 try{for(var key=fail() in (out+="bad",{}))out+="bad";}catch(e){out+=key;}
 try{for(var key="new" in fail())out+="bad";}catch(e){out+=key;}
}
f();
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "enumerates an ordinary object after a comma expression",
  () =>
    agreesWithNode(
      `
var out="";
function f(){for(var key=3 in (out+=key,{a:1,b:2}))out+=key;}
f();
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it("keeps an unproved with binding out of the initializer route", async () => {
  const bodies = await abortBodies("function g(o){with(o){for(var key=2 in {}){}}} g({key:1});", runnerOptions());
  expect(bodies).toEqual([expect.stringContaining("for-in initializer outside a sloppy function's hoisted var")]);
}, 180000);
it("does not mistake an existing script var for a function var", async () => {
  expect(await refusal("var key; for(var key=2 in {}) {}", runnerOptions())).toContain(
    "module binding key has no exact typed storage: not-direct",
  );
}, 180000);
