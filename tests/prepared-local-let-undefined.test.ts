// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
it.each([
  "function f(){let x;return x===undefined;}var out=f();",
  "function f(){let sum=0;for(let i=0;i<3;i++){let x;if(x!==undefined)throw 1;x=i;sum+=x;}return sum;}var out=f();",
  "var x=2;function f(){let x;return x;}var out=f()===undefined && x===2;",
  "function f(){if(true){let x;}return typeof x;}var out=f();",
])("initializes the lexical binding on each execution of its declaration", async (source) => {
  await agreesWithNode(source + "out=String(out);", true, runnerOptions(), freshRealmOut);
});
