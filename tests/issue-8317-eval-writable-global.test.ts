// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "direct eval updates the value and keeps its attributes",
  () =>
    agreesWithNode(
      `
var realm=Function("return this;")();function getRealm(){return realm;}
Object.defineProperty(getRealm(),"published",{value:function(){return 7},writable:true,enumerable:false,configurable:false});
eval("{ function published(){return 42;} }");
var d=Object.getOwnPropertyDescriptor(globalThis,"published");
var out=""+published()+d.enumerable+d.configurable+d.writable;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "indirect eval keeps an unreached declaration unchanged",
  () =>
    agreesWithNode(
      `
var realm=Function("return this;")();function getRealm(){return realm;}
Object.defineProperty(getRealm(),"published",{value:function(){return 7},writable:true,enumerable:false,configurable:true});
(0,eval)("if(false) { function published(){return 42;} }");
var d=Object.getOwnPropertyDescriptor(globalThis,"published");
var out=""+published()+d.enumerable+d.configurable+d.writable;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

const setup = 'var realm=Function("return this;")();function getRealm(){return realm;}';
it.each([
  ["accessor", setup, "get:function(){return 1}"],
  ["read-only", setup, "value:1,writable:false"],
  ["rebound alias", setup + "var realm={};", "writable:true"],
  ["rebound getter", setup + "getRealm=function(){return {}};", "writable:true"],
  ["restricted global", setup.replaceAll("realm", "NaN"), "writable:true"],
  ["duplicate field", setup, "writable:false,writable:true"],
  ["computed descriptor", setup, "['writable']:true"],
])(
  "runs a block function of an eval beside %s",
  async (_, prefix, descriptor) => {
    await agreesWithNode(
      `var out; ${prefix}
  try {
    Object.defineProperty(getRealm(),"other",{${descriptor}});
    eval("{ function other(){} }");
    out = typeof other;
  } catch (e) { out = e.name; }`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  },
  180000,
);

it.each([
  "realm.x",
  "globalThis.x",
  "getRealm().x",
  "holder.ref.x",
  "(function(){return this})().x",
  "(function(){return this.realm})().x",
])(
  "reads a script var as %s after publication",
  async (read) => {
    await agreesWithNode(
      `var x=7; var holder={ref:globalThis}; ${setup}
  Object.defineProperty(getRealm(),"published",{value:1,writable:true});
  eval("{ function published(){} }");
  var out = String(${read});`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  },
  180000,
);

it.each(["this.x", "this.valueOf().x"])(
  "reads a var declared after the eval as %s",
  async (expression) => {
    await agreesWithNode(
      `${setup}
  Object.defineProperty(getRealm(),"published",{value:1,writable:true});
  eval("{ function published(){} }");
  var x=7; var out = String((function(){return ${expression}})());`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  },
  180000,
);

it("an eval that a getter of the global object replaces declares nothing", async () => {
  await agreesWithNode(
    `${setup.replace("return realm", "eval=function(){}; return realm")}
  Object.defineProperty(getRealm(),"published",{writable:true});
  var out = typeof published;
  eval("{ function published(){} }");
  out += typeof published;`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
