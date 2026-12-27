// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10215) A key that is not spelled may be `__proto__` once the file has that text. It then leads to the prototypes of
 * the language, which the analysis no longer follows one by one: Lodash made it give up.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { comparedWithNode } from "./helpers/functions-that-run.js";

/** `k` is "__proto__", `n` "foo" and `b` "bar", which the analysis can't tell. */
const UNKNOWN_KEYS = `var a=["__pro","to__","fo","o","ba","r"],k=a[0]+a[1],n=a[2]+a[3],b=a[4]+a[5];Object.hasOwn({},"__proto__");`;

const FUNCTIONS_OF_BUILT_INS = [
  `Array.prototype.foo=function(){ran()};[][k].foo()`,
  `Array.prototype.foo=function(){ran()};[][k][n]()`,
  `Array.prototype.foo=function(){ran()};var o={};o.x=[];o.x[k][n]()`,
  `[][k].foo=function(){ran()};[].foo()`,
  `[][k][n]=function(){ran()};[][n]()`,
  `Function.prototype.foo=function(){ran()};(function(){})[k].foo()`,
  `Function.prototype.foo=function(){ran()};Array[k][n]()`,
  `Map.prototype.foo=function(){ran()};new Map()[k].foo()`,
  `Object.setPrototypeOf([][k],{foo(){ran()}});[].foo()`,
  `[][k][k]={foo(){ran()}};[].foo()`,
  `[][k].__proto__={foo(){ran()}};[].foo()`,
  `Object.defineProperty([][k],"foo",{value(){ran()}});[].foo()`,
  `Object.defineProperty([][k],"foo",{get(){ran();return 1}});[].foo`,
  `Object.defineProperty([][k],"foo",{set(v){ran()}});[].foo=1`,
  `Object.defineProperty(Array.prototype,"foo",{get(){ran();return 1}});[][k].foo`,
  `Object.defineProperty(Array.prototype,"foo",{get(){return function(){ran()}}});[][k].foo()`,
  `Object.assign([][k],{foo(){ran()}});[].foo()`,
  `Array.prototype.foo={bar(){ran()}};[][k].foo.bar()`,
  `Array.prototype.foo={bar(){ran()}};[][k][n][b]()`,
  `Array.prototype.foo=function(){return{bar(){ran()}}};[][k].foo().bar()`,
  `Array.prototype.foo=function(){this.bar()};var x=[];x.bar=function(){ran()};x[k].foo.call(x)`,
  `Array.prototype.foo=function(){this.bar()};var x=[];x.bar=function(){ran()};x[k][n].call(x)`,
  `Array.prototype.foo=function(g){g()};[][k].foo(function(){ran()})`,
  `Array.prototype.foo=function(){return this};Array.prototype.bar=function(){ran()};[][k].foo().bar()`,
  `[][k].constructor.foo=function(){ran()};Array.foo()`,
  `[][k][k].foo=function(){ran()};({}).foo()`,
  `[][k][k].foo=function(){ran()};(1).foo()`,
  `var p=[][k][k];p.foo=function(){ran()};new Map().foo()`,
  `class A extends Array{foo(){ran()}};new A()[k].foo()`,
  `class A extends Array{foo(){ran()}};Array.prototype.bar=function(){ran()};new A()[k][k][b]()`,
  `Array.prototype.constructor=function(){ran()};new([][k].constructor)()`,
  `Array.prototype.foo=function(){};Array.prototype.foo.bar=function(){ran()};[][k].foo.bar()`,
  `Array.prototype.foo=function(){};Array.prototype.foo.prototype.bar=function(){ran()};new ([][k].foo)().bar()`,
  `var h=Object.create(Array.prototype);h.foo=function(){ran()};h[k];h.foo()`,
  `[][k].push=function(){ran()};[].push(1)`,
  `[][k].toString=function(){ran();return""};""+[]`,
  `[][k][Symbol.iterator]=function(){ran();return[][Symbol.toStringTag]};try{for(var x of [1]);}catch(e){}`,
  `Object.setPrototypeOf(Array.prototype,{foo(){ran()}});[][k].foo()`,
  `Object.setPrototypeOf(Array.prototype,{foo(){ran()}});[][k][k].foo()`,
  `Array.prototype.__proto__={foo(){ran()}};[][k][n]()`,
  `Reflect.set([][k],"foo",function(){ran()});[].foo()`,
  `Error.prototype.foo=function(){ran()};try{null.x}catch(e){e[k].foo()}`,
  `RegExp.prototype.exec=function(){ran();return null};/a/[k].test.call(/a/,"a")`,
  `var g=(function*(){})();g[k][k].foo=function(){ran()};(function*(){})().foo()`,
  `Object.getPrototypeOf([])[n]=function(){ran()};[][k].foo()`,
  `Array.prototype.foo=function(){ran()};Object.getPrototypeOf(Object.create([][k])).foo()`,
  `Array.prototype.foo=function(){ran()};class B{};Object.setPrototypeOf(B.prototype,[][k]);new B().foo()`,
  `Array.prototype.foo=function(){ran()};var u={};u[k]=[][k];u.foo()`,
];

/** What a built-in object holds runs without a call that the file spells. */
const VALUES_OF_BUILT_INS = [
  `Array.prototype.foo={get bar(){ran();return 1}};[][k].foo.bar`,
  `Array.prototype.foo={set bar(v){ran()}};[][k].foo.bar=1`,
  `Array.prototype.foo={toString(){ran();return""}};""+[][k].foo`,
  `Array.prototype.foo={valueOf(){ran();return 1}};+[][k].foo`,
  `Array.prototype.foo={valueOf(){ran();return 1}};[][k].foo<1`,
  `Array.prototype.foo={[Symbol.iterator]:function*(){ran()}};for(var x of [][k].foo);`,
  `Array.prototype.foo={[Symbol.iterator]:function*(){ran()}};[...[][k].foo]`,
  `Array.prototype.foo={[Symbol.iterator]:function*(){ran()}};var [z]=[][k].foo`,
  `Array.prototype.foo={get bar(){ran()}};var {bar}=[][k].foo`,
  `Array.prototype.foo={get bar(){ran()}};({...[][k].foo})`,
  `Array.prototype.foo={get bar(){ran()}};for(var q in [][k].foo)[][k].foo[q]`,
  `Array.prototype.foo={then(){ran()}};await Promise.race([1,[][k].foo]);await 0`,
  `Array.prototype.foo=function(){ran()};new ([][k].foo)`,
  `Array.prototype.foo=function(){ran()};[][k].foo\`\``,
  `Array.prototype.foo=function(){ran()};class C extends [][k].foo{};new C`,
  `Array.prototype.foo=class{static [Symbol.hasInstance](){ran()}};1 instanceof [][k].foo`,
  `Array.prototype.foo=new Proxy({},{get(){ran()}});[][k].foo.x`,
  `Array.prototype.foo=new Proxy({},{has(){ran()}});"x" in [][k].foo`,
  `Array.prototype.foo=function(){ran()};[1].map([][k].foo)`,
  `Array.prototype.foo=function(){ran()};Array.prototype.map.call([1],[][k].foo)`,
  `Array.prototype.foo=function(){ran()};var u={x:[][k].foo};u.x()`,
  `Array.prototype.foo={get bar(){ran()}};delete [][k].zzz;Object.assign({},[][k].foo)`,
  `Array.prototype.foo={get bar(){ran();return 1}};JSON.stringify([][k].foo)`,
  `Array.prototype.push({foo(){ran()}});[][k][0].foo()`,
  `Array.prototype.push(function(){ran()});[][k].pop()()`,
  `Array.prototype.unshift(function(){ran()});[][k].forEach(function(f){f()})`,
  `[].push.call(Map.prototype,{foo(){ran()}});new Map()[k][0].foo()`,
  `[].push.call(Math,{bar(){ran()}});Object.create(Math)[k][0].bar()`,
  `Object.setPrototypeOf(Array.prototype,{foo:{bar(){ran()}}});[][k].foo.bar()`,
  `Object.setPrototypeOf(Map.prototype,{foo(){return {bar(){ran()}}}});new Map()[k].foo().bar()`,
  `Reflect.setPrototypeOf(Map.prototype,{foo:{get bar(){ran()}}});new Map()[k].foo.bar`,
  `var p={};Object.setPrototypeOf(Map.prototype,p);p.foo={bar(){ran()}};new Map()[k].foo.bar()`,
  `Object.setPrototypeOf(Map,{foo:{bar(){ran()}}});class M extends Map{};M[k].foo.bar()`,
];

const SETS_PROTOTYPE = "function set(o,k){var t={};t[k]={f(){ran()}};t.f()}";

/** Each gives `set` the text "__proto__" on another way. */
const TEXT_AS_KEY = [
  `set({},"__proto__")`,
  `globalThis.g=set;globalThis.g({},"__proto__")`,
  `globalThis.g=set;var h=globalThis["g"];h({},"__proto__")`,
  `globalThis["g"+Math.floor(0.5)]=set;var h=globalThis["g"+0];h({},"__proto__")`,
  `this.g=set;var h=g||Object.hasOwn;h({},"__proto__")`,
  `var h=Date.now()?set:Object.hasOwn;h({},"__proto__")`,
  `Object.hasOwn=set;Object.hasOwn({},"__proto__")`,
  `Object.prototype.hasOwnProperty=function(k){set(this,k)};({}).hasOwnProperty("__proto__")`,
  `Object.prototype.hasOwnProperty=function(k){set(this,k)};var h=Object.prototype.hasOwnProperty;h.call({},"__proto__")`,
  `var h=set.call;h.call(set,0,{},"__proto__")`,
  `var h=set.bind(0,{});h("__proto__")`,
  `set.call(0,{},"__proto__")`,
  `set.apply(0,[{},"__proto__"])`,
  `var h=Object.prototype.hasOwnProperty;h.call=function(o,k){set(o,k)};h.call({},"__proto__")`,
  `Function.prototype.call=function(o,k){set(o,k)};Object.prototype.hasOwnProperty.call({},"__proto__")`,
  `var p=new Proxy({},{getOwnPropertyDescriptor(t,k){set(t,k)}});Object.prototype.hasOwnProperty.call(p,"__proto__")`,
  `var p=new Proxy({},{getOwnPropertyDescriptor(t,k){set(t,k)}});Object.hasOwn(p,"__proto__")`,
  `var p=new Proxy({},{has(t,k){set(t,k)}});"__proto__" in p`,
  `var G=(0,eval)("this");G.g=set;G.g({},"__proto__")`,
  `var G=Function("return this")();G.g=set;var h=G.g;h({},"__proto__")`,
  `var m=new Map([["a",set]]);m.get("a")({},"__proto__")`,
  `[set][Math.floor(0.5)]({},"__proto__")`,
];

/**
 * Before the repair 4 million calls were not enough. 260,000 were after it, and 490,000 are since the analysis also
 * follows what Lodash reads off the global object (#10198).
 */
const CALLS_FOR_LODASH = 600_000;

describe("#10215 — an unknown key that may be `__proto__`", () => {
  it("finishes the analysis of Lodash, which asks an object for `__proto__`", () => {
    const text = readFileSync(createRequire(import.meta.url).resolve("lodash/lodash.js"), "utf8");
    const { entryFile, checker } = analyzeMultiSource({ "./a.js": text }, "./a.js", undefined, { allowJs: true });
    expect(knownTypes(entryFile, checker, { isCompiled: true, mostCalls: CALLS_FOR_LODASH })).toBeDefined();
  }, 60_000);

  it.each([...FUNCTIONS_OF_BUILT_INS, ...VALUES_OF_BUILT_INS])("knows what runs in Node: %s", async (code) => {
    const { wrong, calls } = await comparedWithNode(UNKNOWN_KEYS + code);
    expect(wrong).toEqual([]);
    expect(calls).toBeGreaterThan(0);
  });

  it.each(TEXT_AS_KEY)("sees where the text becomes a key: %s", async (code) => {
    const { wrong, calls } = await comparedWithNode(SETS_PROTOTYPE + code);
    expect(wrong).toEqual([]);
    expect(calls).toBeGreaterThan(0);
  });
});
