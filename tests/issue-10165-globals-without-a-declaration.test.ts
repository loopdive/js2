// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10165: a global that only a store creates holds what the file stores, and `var g = this` alone hands out no name. */
import { describe, expect, it } from "vitest";
import { comparedWithNode } from "./helpers/functions-that-run.js";
import { checkScript } from "./helpers/sealed-programs.js";

const POINT = `
function P(x) { this.x = x; }
P.prototype.next = function () { return new P(this.x + 1); };`;
const program = (top: string, use: string): string => `${POINT}
${top}
function test() {
  var p = new P(1), out = [];
  for (var i = 0; i < 3; i++) p = p.next();
  ${use}
  return out.join() + p.x;
}`;

const LEAVES: Record<string, readonly [top: string, use: string]> = {
  "what a function gives": [
    `function run(f) { result = f(); return result; }`,
    `run(function () { return p; }); out.push(result.x, typeof result);`,
  ],
  "a counter": [``, `for (count = 0; count < 3; count++) p = p.next(); out.push(count);`],
  "before its first store": [``, `out.push(typeof late); late = p; out.push(late.x);`],
  "a shorthand": [``, `value = p; var o = { value }; o.value.x = "s"; out.push(typeof p.x);`],
  // The checker finds no declaration there, but the name is no missing one.
  "the function of a block from outside it": [
    `function around() { { function inner() { return 3; } } return inner(); }`,
    `out.push(around(), around() + 1);`,
  ],
  "the global object in a variable": [`var last = new P(1); var ALL = this;`, `last = p; out.push(last.next().x);`],
};

/** Here code that has the global object can change the names. */
const REACHED: Record<string, readonly [top: string, use: string]> = {
  "by `this`": [`var all = this;`, `value = p; all.value = 5; out.push(value);`],
  "by a text": [`var all = this; var last = 1;`, `last = p; globalThis["all"].last = 5; out.push(last);`],
  "by a key": [``, `value = p; var k = ["val", "ue"].join(""); globalThis[k] = 5; out.push(value);`],
  "by a setter": [
    ``,
    `globalThis.__defineSetter__("value", function (v) { v.x = "s"; }); value = p; out.push(typeof p.x);`,
  ],
  "by a prototype": [``, `globalThis.__proto__ = { set value(v) { v.x = "s"; } }; value = p; out.push(typeof p.x);`],
  "by a sloppy function": [`function set() { this.value = 5; }`, `value = p; set(); out.push(value);`],
};

/** Each runs \`ran\` through such a global. */
const RUNS: readonly string[] = [
  `function f(){g=()=>ran()};f();g()`,
  `g=()=>ran();globalThis.g()`,
  `g=()=>ran();var k="g";globalThis[k]()`,
  `globalThis.g=()=>ran();g();g=1`,
  `g=1;var o=globalThis;o.g=()=>ran();g()`,
  `g=1;(function(){this.g=()=>ran()})();g()`,
  `g=1;Object.assign(globalThis,{g:()=>ran()});g()`,
  `g=()=>ran();Object.values(globalThis).forEach(v=>v.name==="g"&&v())`,
  `g=1;Object.defineProperty(globalThis,"g",{get(){ran()}});g`,
  `Object.defineProperty(Object.prototype,"g",{set(v){v()},configurable:true});g=()=>ran();delete Object.prototype.g`,
  `Object.prototype.g=()=>ran();g();delete Object.prototype.g;g=1`,
  `{function g(){ran()}}g();g=1`,
  `{function g(){}}g=()=>ran();g()`,
  `[g]=[()=>ran()];g()`,
  `({g}={g:()=>ran()});g()`,
  `for(g of [()=>ran()])g()`,
  `for(g in {a:1})if(g==="a")(()=>ran())()`,
  `if(typeof g==="undefined")(()=>ran())();g=1`,
  `g=null;g??=()=>ran();g()`,
  `g=1;g+="";if(g==="1")(()=>ran())()`,
  `g=()=>1;delete globalThis.g;try{g()}catch{ran()}`,
  `function f(){"use strict";try{g=1}catch{ran()}};f()`,
  `g=()=>ran();new Function("g()")()`,
  `g=()=>ran();var G=globalThis;G.g()`,
  `g=()=>ran();var G=globalThis;eval("G.g()")`,
  `g=()=>ran();function f(g){g()};f(g)`,
  `escape=()=>ran();escape()`,
  `g=()=>ran();({g}).g()`,
  `g=()=>ran();(({g})=>g())({g})`,
  `globalThis.__proto__={go(){ran()}};go()`,
];

describe("#10165 globals without a declaration", () => {
  it.each(Object.entries(LEAVES))("keeps the layout: %s", (_name, [top, use]) => checkScript(program(top, use), ["P"]));

  it.each(Object.entries(REACHED))("a name is reached %s", (_name, [top, use]) => checkScript(program(top, use), []));

  it.each(RUNS)("knows what runs in Node: %s", async (code) => {
    const { wrong, calls } = await comparedWithNode(code);
    expect(wrong).toEqual([]);
    expect(calls).toBeGreaterThan(0);
  });
});
