// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9943) A function that nothing runs has no code in the module, also in a bundle of CommonJS modules.
import { afterEach, describe, expect, it } from "vitest";
import { BUNDLER } from "./helpers/bundler-helpers.js";
import { comparedWithNode } from "./helpers/functions-that-run.js";
import { BACKENDS, compiled, keepsText, runs } from "./helpers/whole-program.js";

const SLOW = 120_000;
const both = <T>(programs: Record<string, T>) =>
  BACKENDS.flatMap((backend) => Object.entries(programs).map(([name, code]) => [backend, name, code] as const));

/** Nothing runs the function that holds "unused", and the program still sees its object. */
const DROPS: Record<string, string> = {
  "a declaration": `function f() { return "unused"; } if (f.name + f.length !== "f0") throw 1;`,
  "a method": `class A { m() { return "unused"; } n() { return 1; } } if (new A().n() !== 1 || typeof new A().m !== "function") throw 1;`,
  "a getter": `const o = { get a() { return "unused"; }, b: 1 }; if (o.b !== 1 || Object.keys(o).length !== 2) throw 1;`,
  "a generator that nobody resumes": `function* g() { yield "unused"; } if (typeof g !== "function") throw 1;`,
  "what only such a function calls": `function f() { g(); } function g() { return "unused"; } if (typeof f !== "function") throw 1;`,
  "a function in such a function": `const f = () => [1].map(() => "unused"); if (typeof f !== "function") throw 1;`,
  // (#10163) Nothing parses the text as JSON.
  "a method of a property, beside a source text with the key __proto__": `
    const source = 'o["__proto__"]', o = {};
    o[source.slice(3)] = { m() { return "unused"; } };
    if (o.m?.()) throw 1;`,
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

/** (#10715) `last` runs `#m` after the analysis has seen what other code can do with the class and its instances. */
const LATE = "class A{#m(){ran()} constructor(){globalThis.later=()=>{globalThis.last=()=>{this.#m()}}}};";
const COPY =
  "for(const k of Reflect.ownKeys(Array))if(!(k in A))Reflect.defineProperty(A,k,Reflect.getOwnPropertyDescriptor(Array,k));";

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
    `function* h(){yield 1};var h1=h();h1.next=()=>{ran();return {done:true}};for(const x of h1);`,
    `function* h(){yield 1};var h1=h();h1.return=()=>{ran();return {}};for(const x of h1)break;`,
    `function* h(){yield 1};var h1=h();Object.defineProperty(h1,"next",{get(){ran();return ()=>({done:true})}});[...h1]`,
    `function* h(){yield 1};var h1=h();h1.next=()=>{ran();return {done:true}};var [q1]=h1`,
    `function* h(){yield 1};var h1=h();h1.next=()=>{ran();return {done:true}};Array.from(h1)`,
    `function* h(){yield 1};var h1=h();h1.next=()=>{ran();return {done:true}};new Set(h1)`,
    `function* h(){yield 1};var h1=h();h1.next=()=>{ran();return {done:true}};function* g(){yield* h1};[...g()]`,
    `async function* h(){yield 1};var h1=h();h1.next=async()=>{ran();return {done:true}};(async()=>{for await(const x of h1);})()`,
    `var h1=[1].values();h1.next=()=>{ran();return {done:true}};Math.max(...h1)`,
    `var h1=[1].values();h1.next=()=>{ran();return {done:true}};h1.map((x)=>x).next()`,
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
  "private methods of a class that other code has too": [
    `${LATE}const a=new A;globalThis.all=[a,A];globalThis.put=v=>{a.__proto__=v};later();last()`,
    `${LATE}const a=new A;globalThis.all=[a,A];globalThis.put=v=>{Object.setPrototypeOf(a,v)};later();last()`,
    `${LATE}globalThis.A=A;${COPY}globalThis.make=()=>new A;make();later();last()`,
    `let use;class A{#m(){ran()} static{use=o=>o.#m()}};globalThis.A=A;class B extends globalThis["A"+""]{};use(new B)`,
    `globalThis.R=function(o){return o};let use;class S extends R{#m(){ran()} static{use=o=>o.#m()}};const o={};new S(o);use(o)`,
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

/** Values that take a way of their own to the place that calls them. Each needs a program of its own. */
/** Methods that the language calls by name, stored under a key that is not spelled, as transpiled classes do it. */
const UNSPELLED: readonly string[] = [
  `var def=(o,k,v)=>k in o?Object.defineProperty(o,k,{value:v}):o[k]=v;class C{constructor(){def(this,"toString",()=>{ran();return ""})}};""+new C`,
  `function dp(t,p){for(var d of p)Object.defineProperty(t,d.key,d)};function P(){};dp(P.prototype,[{key:"toString",value(){ran();return ""}}]);""+new P`,
  `var o={};o[["toJSON"][0]]=()=>ran();JSON.stringify([o])`,
  `var o={[["valueOf"][0]](){ran();return 1}};o<2`,
  `var o=Object.fromEntries([["toString",()=>{ran();return ""}]]);""+o`,
];

const CARRIED: readonly string[] = [
  `class A extends Array{join(){ran()}};""+new A`,
  `class D extends Date{toISOString(){ran()}};JSON.stringify({d:new D(0)})`,
  `var e=new Error("x");Error.prepareStackTrace=()=>ran();e.stack`,
  `Error.prepareStackTrace=(e,[c])=>c.toString().replace(/./,()=>ran());new Error("x").stack`,
  `var it={[Symbol.iterator](){return {next(){return {done:false}},return(v){v();return {done:true}}}}};function*g(){yield* it};var x=g();x.next();x.return(()=>ran())`,
  `var o={__proto__(){ran()}};for(const k of Object.keys(o))o[k]()`,
  `({get __proto__(){ran()}}).__proto__`,
  `Array.prototype.foo="m";var o={m(){ran()}};o[Object.keys({a:1})["foo"]]()`,
  `var s=Symbol(),o={[s](){ran()}};o[Object.getOwnPropertySymbols(o)[0]]()`,
  `var s=Symbol(),o={[s](){ran()}};Object.getOwnPropertyDescriptors(o)[s].value()`,
  `"a".replace("a",(()=>({toString(){ran();return ""}})).bind())`,
  `Object.fromEntries({*[Symbol.iterator](){yield [{toString(){ran();return "a"}},1]}})`,
  `class R extends RegExp{exec(){return {0:{toString(){ran();return "a"}},index:0,length:1}}};"abc".replace(new R("a"),"x")`,
  `var o={toJSON:Date.prototype.toJSON,toISOString(){ran()}};JSON.stringify(o)`,
  `class C{toISOString(){ran()}};C.prototype.toJSON=Date.prototype.toJSON;JSON.stringify(new C)`,
  `var o={toString:Array.prototype.toString,join(){ran()}};""+o`,
  `var f=()=>{ran();return {}};try{f()=1}catch{}`,
  `var f=()=>{ran();return {}};try{f()++}catch{}`,
  `function*g(){(yield* h())()};function*h(){return ()=>ran()};g().next()`,
  `function*g(){(yield* {[Symbol.iterator](){return {next(){return {done:true,value:()=>ran()}}}}})()};g().next()`,
  `async function*g(){(yield* h())()};async function*h(){return ()=>ran()};await g().next()`,
  `(await Promise.allSettled([Promise.reject(()=>ran())]))[0].reason()`,
  `(await Promise.allSettled([()=>ran()]))[0].value()`,
  `try{await Promise.any([Promise.reject(()=>ran())])}catch(e){e.errors[0]()}`,
  `TypeError.go=()=>ran();try{null.x}catch(e){e.constructor.go()}`,
  `function F(){new.target.s()};F.prototype={};F.s=()=>ran();new F`,
  `class A{constructor(){new.target.s()}};class B extends A{static s(){ran()}};new B`,
  `class B{constructor(o){return o}};class S extends B{#p(){ran()} static go(o){o.#p()}};var o={};new S(o);S.go(o)`,
  `class B{constructor(o){return o}};class S extends B{get #p(){ran()} static go(o){o.#p}};var o={};new S(o);S.go(o)`,
  `class B{constructor(o){return o}};class S extends B{#p=()=>ran();static go(o){o.#p()}};var o={};new S(o);S.go(o)`,
  `var o={length(){ran()},name(){}};for(const k of Object.getOwnPropertyNames((()=>{}).bind()))o[k]()`,
  `var t={};t[Object.keys({["__proto__"]:1})[0]]={f(){ran()}};t.f()`,
  `var t={};for(const k of Object.keys(JSON.parse('{"__proto__":1}')))t[k]={f(){ran()}};t.f()`,
  `var t={};for(const k of Object.keys(globalThis.JSON.parse('{"__proto__":1}')))t[k]={f(){ran()}};t.f()`,
  `var t={};for(const k of Object.keys(JSON[["par","se"].join("")]('{"__proto__":1}')))t[k]={f(){ran()}};t.f()`,
  `var t={};for(const k of Object.keys(['{"__proto__":1}'].map(JSON.parse)[0]))t[k]={f(){ran()}};t.f()`,
  `var t={};for(const k of Object.keys(new Proxy(JSON.parse,{})('{"__proto__":1}')))t[k]={f(){ran()}};t.f()`,
  `var t={};for(const k of Object.keys(Object.getOwnPropertyDescriptors(JSON).parse.value('{"__proto__":1}')))t[k]={f(){ran()}};t.f()`,
  `var keys=(s)=>Object.keys(JSON.parse(s)),t={};for(const k of keys('{"__proto__":1}'))t[k]={f(){ran()}};t.f()`,
  `Array.prototype[1]="b";var o={a(){},b(){ran()}};o[Object.keys({a:1})[1]]()`,
  `import({toString(){ran();throw 1}}).catch(()=>{})`,
  `Object.defineProperty(String.prototype,"toLocaleString",{get(){ran();return ()=>""}});["a"].toLocaleString()`,
  `Object.defineProperty(this,"zz",{get(){ran()}});zz`,
];

/** What Node has not, so that only the compiled program shows it. */
const BEYOND_NODE = [
  `["a","b"].values().join({toString(){ran();return "-"}})`,
  `[{toString(){ran();return "a"}},"b"].values().join()`,
  `Iterator.prototype.includes.call({next(){ran();return {done:true}}},1)`,
  `[...Iterator.prototype.chunks.call({next(){ran();return {done:true}}},1)]`,
  `[...Iterator.prototype.windows.call({get next(){ran();return ()=>({done:true})}},1)]`,
  `[...Iterator.zip([{[Symbol.iterator](){ran();return [1][Symbol.iterator]()}}])]`,
  `[...Iterator.zipKeyed({get a(){ran();return [1]}})]`,
  `new ArrayBuffer(8).sliceToImmutable({valueOf(){ran();return 0}},4)`,
  `Promise.allKeyed({get a(){ran();return 1}})`,
];

describe("#9943 — functions that nothing runs", () => {
  // A compile blocks the worker, and vitest gives up on one that reports nothing for a minute.
  afterEach(() => new Promise<void>((resolve) => setImmediate(resolve)));

  it.each(both(DROPS))(
    "%s leaves out the code of %s",
    async (backend, _name, code) => {
      const result = await compiled(`${code}\n// a comment, not a text: unused`, backend);
      expect(keepsText(result, backend, "unused")).toBe(false);
      runs(result.binary);
    },
    SLOW,
  );

  it.each([...UNSPELLED, ...CARRIED, ...Object.values(RUNS).flat()])("knows what runs in Node: %s", async (code) => {
    const { wrong, calls } = await comparedWithNode(code);
    expect(wrong).toEqual([]);
    expect(calls).toBeGreaterThan(0);
  });

  // Both backends leave out the same functions.
  it.each(Object.entries({ ...RUNS, "what js2 has beyond Node": BEYOND_NODE }))(
    "keeps what runs by %s",
    async (_name, codes) => {
      const checked = codes.map((code) => `{ count = 0; ${code}; if (count === 0) throw ${JSON.stringify(code)}; }`);
      const program = `let count = 0; function ran() { count++; }\n${checked.join("\n")}`;
      runs((await compiled(program, "wasmgc")).binary);
    },
    SLOW,
  );
});
