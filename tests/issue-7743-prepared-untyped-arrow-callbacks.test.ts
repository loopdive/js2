// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each([
  'function run(f){try{f();}catch(e){return e;}}var out=run(()=>{throw "ok";});',
  "var f=(x)=>x+1;var out=f(41);",
  "var f=()=>{};var out=typeof f();",
  "var make=function(){var n=1;var f=()=>n;n=2;return f;};var out=make()();",
  "var f=(a)=>{a=a+1;return a;};var out=f(41);",
  "var f=x=>++x;var out=f(4);",
  "var f=(x,y)=>typeof y;var out=f(1);",
  "var f=x=>x;var out=f(1,2);",
  "var g=this;var f=()=>this;var out=f.call({})===g;",
  "var o={m:function(){var f=()=>this;return f();}};var out=o.m()===o;",
  "var o={m:function(){return ()=>()=>this;}};var out=o.m()()()===o;",
  'var f=()=>1;var out=typeof f.prototype+":"+f.length+":"+f();',
])("lowers a synchronous arrow through the function ABI", async (source) => {
  await agreesWithNode(`${source}\nout=String(out);`, true, runnerOptions(), freshRealmOut);
});
