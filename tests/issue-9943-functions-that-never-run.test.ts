// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9943) A function that nothing runs has no code in the module, also in a bundle of CommonJS modules.
import { describe, expect, it } from "vitest";
import { BACKENDS, compiled, keepsText, runs } from "./helpers/whole-program.js";

const SLOW = 120_000;
const both = <T>(programs: Record<string, T>) =>
  BACKENDS.flatMap((backend) => Object.entries(programs).map(([name, code]) => [backend, name, code] as const));

/** Esbuild's wrapper, and the copy that an import of such a module gets. */
const BUNDLER = `
var { defineProperty: define, getOwnPropertyDescriptor: describe, getOwnPropertyNames: names } = Object;
var hasOwn = Object.prototype.hasOwnProperty;
var commonJS = (cb, mod) => function require() {
  return mod || (0, cb[names(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var copy = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of names(from))
      if (!hasOwn.call(to, key) && key !== except)
        define(to, key, { get: () => from[key], enumerable: !(desc = describe(from, key)) || desc.enumerable });
  }
  return to;
};
var toESM = (mod) => copy(define(Object.create(Object.getPrototypeOf(mod)), "default", { value: mod, enumerable: true }), mod);
`;

/** Nothing runs the function that holds "unused", and the program still sees its object. */
const DROPS: Record<string, string> = {
  "a declaration": `function f() { return "unused"; } if (f.name + f.length !== "f0") throw 1;`,
  "a method": `class A { m() { return "unused"; } n() { return 1; } } if (new A().n() !== 1 || typeof new A().m !== "function") throw 1;`,
  "a getter": `const o = { get a() { return "unused"; }, b: 1 }; if (o.b !== 1 || Object.keys(o).length !== 2) throw 1;`,
  "a generator that nobody resumes": `function* g() { yield "unused"; } if (typeof g !== "function") throw 1;`,
  "what only such a function calls": `function f() { g(); } function g() { return "unused"; } if (typeof f !== "function") throw 1;`,
  "a function in such a function": `const f = () => [1].map(() => "unused"); if (typeof f !== "function") throw 1;`,
  "a CommonJS module's export": `${BUNDLER}
    var requireLib = commonJS({ "lib.js"(exports, module) {
      function List() { this.size = 0; }
      List.prototype.add = function () { this.size++; };
      List.prototype.clear = function () { return "unused"; };
      module.exports = List;
    } });
    var lib = toESM(requireLib());
    const list = new lib.default(); list.add(); if (list.size !== 1) throw 1;`,
  "an error class that captures its stack": `
    function Failure(message) {
      this.message = message;
      if (Error.captureStackTrace) Error.captureStackTrace(this, Failure);
    }
    Failure.prototype.explain = function () { return "unused"; };
    if (typeof new Failure("a").stack !== "string") throw 1;`,
};

/** Each runs `ran` in a way of its own, most of them by a function that no code calls by name. */
const RUNS: Record<string, readonly string[]> = {
  accessors: [
    `({get a(){ran()}}).a`,
    `({set a(v){ran()}}).a=1`,
    `JSON.stringify([{get a(){ran()}}])`,
    `Object.assign({}, {get a(){ran()}})`,
    `Object.assign({set a(v){ran()}}, {a:1})`,
    `({...{get a(){ran()}}})`,
    `var {...rr}={get a(){ran()}}`,
    `Object.entries({get a(){ran()}})`,
    `Object.values({get a(){ran()}})`,
    `var o={};Object.defineProperty(o,"a",{get(){ran()}});o.a`,
    `var o={};o.__defineGetter__("a",()=>{ran()});o.a`,
    `var o=Object.create({get a(){ran()}});o.a`,
    `({__proto__:{get a(){ran()}}}).a`,
    `class A{static set v(x){ran()}};A.v=1`,
    `class A{get #p(){ran()} q(){return this.#p}};new A().q()`,
    `({get a(){ran()}}).__lookupGetter__("a")()`,
    `Object.defineProperty(String.prototype,"zz",{get(){ran()}});"a".zz`,
    `Reflect.set({set a(v){ran()}},"a",1)`,
  ],
  conversions: [
    `""+{toString(){ran();return ""}}`,
    `+{valueOf(){ran();return 1}}`,
    "`${{toString(){ran();return ''}}}`",
    `1*{[Symbol.toPrimitive](){ran();return 1}}`,
    `JSON.stringify({toJSON(){ran()}})`,
    `({})[{toString(){ran();return "a"}}]`,
    `({valueOf(){ran();return 1}})<2`,
    `({valueOf(){ran();return 1}})==1`,
    `var o={valueOf(){ran();return 1}};o++`,
    `"abc".indexOf({toString(){ran();return "a"}})`,
    `"abc".charAt({valueOf(){ran();return 0}})`,
    `Math.max({valueOf(){ran();return 0}})`,
    `parseInt({toString(){ran();return "1"}})`,
    `new Date({valueOf(){ran();return 0}})`,
    `[].length={valueOf(){ran();return 0}}`,
    `[{toString(){ran();return ""}}].join()`,
    `String([{toString(){ran();return ""}}])`,
    `String(Object.assign(new Error,{message:{toString(){ran();return ""}}}))`,
    `class E extends Error{get name(){ran();return "E"}};String(new E("x"))`,
    `class E extends Error{get name(){ran();return "E"}};var e={get message(){ran();return "x"}};Error.captureStackTrace(e);e.stack`,
    `new Error({toString(){ran();return ""}})`,
    `new Int8Array(1)[0]={valueOf(){ran();return 1}}`,
    `new DataView(new ArrayBuffer(8)).setInt8(0,{valueOf(){ran();return 1}})`,
    `BigInt({valueOf(){ran();return 1}})`,
    `Symbol({toString(){ran();return ""}})`,
  ],
  iteration: [
    `for(const x of {[Symbol.iterator](){ran();return [][Symbol.iterator]()}});`,
    `[...{[Symbol.iterator](){return {next(){ran();return {done:true}}}}}]`,
    `for(const x of {[Symbol.iterator](){return {next(){return {done:false}},return(){ran();return {}}}}})break;`,
    `var [q]={[Symbol.iterator](){return {next(){return {done:false}},return(){ran();return {}}}}}`,
    `Array.from([1],()=>{ran()})`,
    `Object.fromEntries({[Symbol.iterator](){ran();return [][Symbol.iterator]()}})`,
    `new Map({[Symbol.iterator](){ran();return [][Symbol.iterator]()}})`,
    `class M extends Map{set(a,b){ran();return super.set(a,b)}};new M([[1,2]])`,
    `class M extends Set{add(a){ran();return super.add(a)}};new M([1])`,
    `function* g(){yield* {[Symbol.iterator](){ran();return [][Symbol.iterator]()}}};[...g()]`,
    `function* g(){yield* {[Symbol.iterator](){return {next(){return {done:false}},throw(){ran();return {done:true}}}}}};var g1=g();g1.next();g1.throw(1)`,
    `function* g(){ran()};g().next()`,
    `function* g(){try{yield 1}finally{ran()}};var g1=g();g1.next();g1.return()`,
    `new Int8Array({[Symbol.iterator](){ran();return [][Symbol.iterator]()}})`,
    `new Set([1]).union({size:1,has(){return true},keys(){ran();return [][Symbol.iterator]()}})`,
    `[1].values().map(()=>{ran()}).next()`,
    `Iterator.from({next(){ran();return {done:true}}}).next()`,
  ],
  "callbacks of built-ins": [
    `JSON.stringify({a:1},(k,v)=>{ran();return v})`,
    `JSON.parse('[1]',(k,v)=>{ran();return v})`,
    `[2,1].sort((a,b)=>{ran();return a-b})`,
    `[2,1].toSorted((a,b)=>{ran();return a-b})`,
    `Object.groupBy([1],()=>{ran();return "a"})`,
    `new Map([[1,2]]).forEach(()=>{ran()})`,
    `"a".replace("a",()=>{ran();return ""})`,
    `"a".replaceAll(/a/g,()=>{ran();return ""})`,
    `[1].flatMap(()=>{ran();return []})`,
    `[1,2].reduce(()=>{ran()})`,
    `[1].findLast(()=>{ran()})`,
    `new Int8Array(1).map(()=>{ran();return 1})`,
    `Reflect.apply(()=>ran(),null,[])`,
    `Reflect.construct(function(){ran()},[])`,
    `(function(){ran()}).bind(null)()`,
    `(function(){ran()}).call()`,
    `(function(){ran()}).apply(null,[])`,
    "(()=>{ran()})`x`",
    `[()=>ran()].forEach((f)=>f())`,
    `[[()=>ran()]].flat()[0]()`,
    `var k={};new WeakMap([[k,()=>ran()]]).get(k)()`,
    `new Promise(()=>{ran()})`,
  ],
  "classes and their symbols": [
    `1 instanceof {[Symbol.hasInstance](){ran()}}`,
    `class A extends Array{static get [Symbol.species](){ran();return Array}};new A(1,2).map(x=>x)`,
    `class A{constructor(){ran()}};class B extends A{};new B`,
    `class A{f(){ran()}};class B extends A{f(){super.f()}};new B().f()`,
    `class A{static{ran()}}`,
    `class A{x=ran()};new A`,
    `class A{#p(){ran()} q(){this.#p()}};new A().q()`,
    `class A{constructor(x){if(x)ran()}};new (new A).constructor(1)`,
    `class A{f(){ran()}};Object.getPrototypeOf(new A).f()`,
    `"a".replace({[Symbol.replace](){ran()}},"")`,
    `"a".split({[Symbol.split](){ran()}})`,
    `"a".match({[Symbol.match](){ran()}})`,
    `Object.prototype.toString.call({get [Symbol.toStringTag](){ran()}})`,
    `[].concat({get [Symbol.isConcatSpreadable](){ran()}})`,
    `var r=/a/;r.exec=function(){ran();return null};r.test("a")`,
  ],
  "names found by code": [
    `var t={a(){ran()}};for(const k in t)t[k]()`,
    `var t={a(){ran()}};Object.keys(t).forEach(k=>t[k]())`,
    `var y=Symbol();var t={[y](){ran()}};t[y]()`,
    `Object.getOwnPropertyDescriptor({a(){ran()}},"a").value()`,
    `function A(){};A.f=()=>ran();function B(){};for(const k of Object.getOwnPropertyNames(A))if(!(k in B)||k==="f")B[k]=A[k];B.f()`,
    `var c=(cb,mod)=>function(){return mod||(0,cb[Object.getOwnPropertyNames(cb)[0]])((mod={exports:{}}).exports,mod),mod.exports};c({"a.js"(e,mo){mo.exports=()=>ran()}})()()`,
    `var cb={a(){},b(){ran()}};cb[Object.keys(cb)[1]]()`,
    `var cb={a(){},b(){ran()}};cb[Object.keys(cb).reverse()[0]]()`,
    `var cb={a(){}};cb.b=()=>ran();var n=Object.keys(cb)[1];cb[n]()`,
    `var cb={undefined(){ran()}};cb[Object.keys({})[0]]()`,
    `function F(){};F.s=()=>ran();F[Object.getOwnPropertyNames(F).at(-1)]()`,
    `function F(){};F.s=()=>ran();var t={};for(const k of Object.getOwnPropertyNames(F))Object.defineProperty(t,k,{get:()=>F[k]});t.s()`,
    `function F(){};F.prototype.g=()=>ran();var t={};for(const k of Object.getOwnPropertyNames(F))Object.defineProperty(t,k,{get:()=>F[k]});t.prototype.g()`,
    `function F(){};F.prototype={f(){ran()}};new F().f()`,
    `var o={};Object.setPrototypeOf(o,{f(){ran()}});o.f()`,
  ],
  proxies: [
    `new Proxy({}, {get(){ran()}}).x`,
    `"x" in new Proxy({}, {has(){ran();return true}})`,
    `new Proxy(function(){}, {apply(){ran()}})()`,
    `new Proxy({get a(){ran()}},{}).a`,
    `Object.keys(new Proxy({}, {ownKeys(){ran();return []}}))`,
  ],
  "code made while running": [
    `eval("ran()")`,
    `var s="ran"+"()";eval(s)`,
    `function hid(){ran()};eval("hid"+"()")`,
    `globalThis.hid=()=>ran();new Function("hid"+"()")()`,
    `globalThis.hid2=function(){ran()};hid2()`,
  ],
  "the stack hook": [`Error.prepareStackTrace=()=>{ran()};new Error("a").stack`],
  "a method of the language that is replaced": [
    `Array.prototype[Symbol.iterator]=function*(){ran()};var [p1]=[1]`,
    `Number.prototype.zz=function(){ran()};(1).zz()`,
    `Object.defineProperty(Object.prototype,"zz",{set(){ran()},configurable:true});({}).zz=1`,
  ],
};

describe("#9943 — functions that nothing runs", () => {
  it.each(both(DROPS))(
    "%s leaves out the code of %s",
    async (backend, _name, code) => {
      const result = await compiled(`${code}\n// a comment, not a text: unused`, backend);
      expect(keepsText(result, backend, "unused")).toBe(false);
      runs(result.binary);
    },
    SLOW,
  );

  it.each(both(RUNS))(
    "%s keeps what runs by %s",
    async (backend, _name, codes) => {
      const checked = codes.map((code) => `{ count = 0; ${code}; if (count === 0) throw ${JSON.stringify(code)}; }`);
      const program = `let count = 0; function ran() { count++; }\n${checked.join("\n")}`;
      runs((await compiled(program, backend)).binary);
    },
    SLOW,
  );
});
