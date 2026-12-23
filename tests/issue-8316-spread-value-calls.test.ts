// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "retains the receiver and original method across multiple spreads",
  () =>
    agreesWithNode(
      `
var out="", a=[2,3], o={x:7,m:function(a,b,c,d){out+=this.x;out+=arguments.length;out+=a;out+=b;out+=c;out+=d;}};
function change(){o.m=function(){out+="bad";};return a;}
o.m(1,...change(),...[],4);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "exhausts custom iteration before the next argument",
  () =>
    agreesWithNode(
      `
var out="", a=[1], k=0;
a[Symbol.iterator]=function(){out+="i";return {next:function(){out+="n";return {value:++k,done:k>2};}};};
var f=function(a,b,c){out+=a;out+=b;out+=c;};
function tail(){out+="t";return 9;}
f(...a,tail());
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "does not close a failed step or evaluate later arguments",
  () =>
    agreesWithNode(
      `
var out="", a={};
a[Symbol.iterator]=function(){return {next:function(){throw 42;},return:function(){out+="bad";return {};}};};
var f=function(){out+="bad";};
try{f(...a,f());}catch(e){out+=e;}
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "consumes arguments before reporting a noncallable target",
  () =>
    agreesWithNode(
      `
var out="", o={m:1};
function arg(){out+="a";return [4];}
try{o.m(...arg());}catch(e){out+=e instanceof TypeError;}
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "observes array holes and a changing source length",
  () =>
    agreesWithNode(
      `
var out="", a=[1,,3], f=function(){out+=arguments.length;out+=arguments[0];out+=arguments[1];out+=arguments[2];};
Object.defineProperty(a,"0",{get:function(){a.length=2;return 7;}});f(...a,8);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "bypasses inherited index setters",
  () =>
    agreesWithNode(
      `
var out="", a=[9], f=function(x){out+=x;};
Object.defineProperty(Array.prototype,"0",{set:function(){out+="bad";},configurable:true});
f(...a);delete Array.prototype[0];
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "throws before a later argument for a noniterable number",
  () =>
    agreesWithNode(
      `
var out="", f=function(){out+="bad";};try{f(...42,f());}catch(e){out+=e instanceof TypeError;}
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "reads an overridden iterator on the number prototype",
  () =>
    agreesWithNode(
      `
var out="", f=function(x){out+=x;};Number.prototype[Symbol.iterator]=function(){return [7][Symbol.iterator]();};f(...42);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "spreads string code points",
  () =>
    agreesWithNode(
      `
var out="", f=function(a,b){out+=a;out+=b;out+=arguments.length;};f(..."a😀");
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
