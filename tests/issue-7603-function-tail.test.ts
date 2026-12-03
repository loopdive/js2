// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { abortBodies, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each([
  ["a trailing var runs its initializer", "var n=0; function g(){var x=(n=2);} g(); var out=String(n);"],
  [
    "a labelled loop runs before completion",
    "var n=0; function g(){l: for(var i=0;i<3;i++){n=n+1;}} g(); var out=String(n);",
  ],
  ["an explicit return and a normal tail", "function g(c){if(c)return 1; var x=2;} var out=String(g(0))+String(g(1));"],
  [
    "the trailing declaration is hoisted before its initializer runs",
    "var seen='missing'; function g(c){if(c)return 1; seen=String(x); var x=2;} var out=String(g(0))+seen;",
  ],
  [
    "a throwing initializer skips later declarators",
    "var n=0; function g(){var x=fail(), y=bump();} function fail(){throw 7;} function bump(){n=2;return 1;} var out='miss'; try{g();}catch(e){out=String(e)+String(n);}",
  ],
])("%s", async (_, source) => {
  await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
});

it("keeps resource declarations outside the ordinary var tail", async () => {
  const bodies = await abortBodies("function g(){using x=1;} g();", runnerOptions());
  expect(bodies).toEqual(["g: ir/from-ast: unsupported tail statement FirstStatement in g"]);
});
