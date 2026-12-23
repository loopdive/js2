// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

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
  ["effectful getter", setup.replace("return realm", "eval=function(){}; return realm"), "writable:true"],
  ["restricted global", setup.replaceAll("realm", "NaN"), "writable:true"],
  ["duplicate field", setup, "writable:false,writable:true"],
  ["computed descriptor", setup, "['writable']:true"],
])(
  "does not certify %s",
  async (_, prefix, descriptor) => {
    expect(
      await refusal(
        `${prefix}
  Object.defineProperty(getRealm(),"published",{${descriptor}});
  eval("{ function published(){} }");`,
        runnerOptions(),
      ),
    ).toMatch(/not pristine|unmodelled binding/);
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
  "keeps checking %s after publication",
  async (read) => {
    expect(
      await refusal(
        `var x=7; var holder={ref:globalThis}; ${setup}
  Object.defineProperty(getRealm(),"published",{value:1,writable:true});
  eval("{ function published(){} }");
  if (${read}!==7) throw 1;`,
        runnerOptions(),
      ),
    ).toMatch(/not pristine|unmodelled binding/);
  },
  180000,
);

it.each(["this.x", "this.globalThis.x", "this.valueOf().x"])(
  "checks hoisted suffix vars through %s",
  async (expression) => {
    expect(
      await refusal(
        `${setup}
  Object.defineProperty(getRealm(),"published",{value:1,writable:true});
  eval("{ function published(){} }");
  var x=7; if ((function(){return ${expression}})()!==7) throw 1;`,
        runnerOptions(),
      ),
    ).toMatch(/not pristine|unmodelled binding/);
  },
  180000,
);
