// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10161: a key that the file does not spell gives what the built-in object has, and no unknown value. */
import { describe, expect, it } from "vitest";
import { comparedWithNode } from "./helpers/functions-that-run.js";
import { check } from "./helpers/sealed-programs.js";

/** Reads such a key of a function or object of the language that holds a point. */
const program = (use: string): string => `
function P(x) { this.x = x; }
P.prototype.next = function () { return new P(this.x + 1); };
function id(v) { return v; }
function test() {
  var p = new P(1), out = [], name = id("x"), f = id(Math.max), math = id(Math);
  for (var i = 0; i < 3; i++) p = p.next();
  f.last = p;
  ${use}
  return out.join() + p.x;
}`;

const LEAVES: Record<string, string> = {
  "a function": `out.push(typeof f[name]);`,
  "a namespace": `math.last = p; out.push(typeof math[name], typeof math["po" + id("w")]);`,
  "a name that ends in a digit": `math.last = p; out.push(typeof math["log" + 2], typeof f[name + 1]);`,
  "what is stored there": `math[id("ma") + "x"].p = p; Math.max.p.x = "s"; out.push(typeof p.x);`,
  "what is read from there": `Math.max.p = p; math[id("ma") + "x"].p.x = "s"; out.push(typeof p.x);`,
  "a name in two parts": `out.push(typeof f[id("no") + "ne"], typeof f[id("nam") + "e"]);`,
};

/** Each runs \`ran\` through a function that such a key finds. */
const RUNS: readonly string[] = [
  `var o=()=>ran(),s="ca";o[s+"ll"]()`,
  `var o=()=>ran(),s="bi";o[s+"nd"]()()`,
  `var s="ap";Reflect[s+"ply"](()=>ran(),null,[])`,
  `var s="g";Reflect[s+"et"]({get x(){ran()}},"x")`,
  `var s="h";Reflect[s+"as"](new Proxy({},{has(){ran()}}),"x")`,
  `var s="con",o=class{constructor(){ran()}};Reflect[s+"struct"](o,[])`,
  `var s="ass";Object[s+"ign"]({},{get x(){ran()}})`,
  `var s="ass";Object[s+"ign"]({set x(v){ran()}},{x:1})`,
  `var s="define",o={};Object[s+"Property"](o,"x",{get(){ran()}});o.x`,
  `var s="en";Object[s+"tries"]({a:()=>ran()})[0][1]()`,
  `var s="group";Object[s+"By"]([1],()=>ran())`,
  `var s="cre",o=Object[s+"ate"]({go(){ran()}});o.go()`,
  `var s="fr";Array[s+"om"]([1],()=>ran())`,
  `var s="fr";Array[s+"om"]({[Symbol.iterator]:function*(){ran()}})`,
  `var s="o";Array[s+"f"](()=>ran())[0]()`,
  `var s="for";[1][s+"Each"](()=>ran())`,
  `var s="so";[2,1][s+"rt"](()=>{ran()})`,
  `var s="pu",o={length:0};Array.prototype[s+"sh"].call(o,()=>ran());o[0]()`,
  `var s="ma";Array.prototype[s+"p"]=()=>ran();[].map()`,
  `var s="ma";class A extends Array{static get [Symbol.species](){ran();return Array}};new A()[s+"p"](x=>x)`,
  `var s="string";JSON[s+"ify"]({toJSON(){ran()}})`,
  `var s="par";JSON[s+"se"]("1",()=>ran())`,
  `var s="ma";Math[s+"x"]({valueOf(){ran();return 1}})`,
  `var s="lo";Math[s+"g"+2]({valueOf(){ran();return 1}})`,
  `var s="log";Math[s+2]({valueOf(){ran();return 1}})`,
  `var s="r";String[s+"aw"]({raw:["a","b"]},{toString(){ran();return ""}})`,
  `var s="repl";"a"[s+"ace"]("a",()=>ran())`,
  `var s="con";"a"[s+"cat"]({toString(){ran();return ""}})`,
  `var s="for";new Map([[1,1]])[s+"Each"](()=>ran())`,
  `var s="g",m=new Map([[1,()=>ran()]]);m[s+"et"](1)()`,
  `var s="un";new Set([1])[s+"ion"]({size:0,has(){},keys(){ran();return [][Symbol.iterator]()}})`,
  `var s="th";Promise.resolve(1)[s+"en"](()=>ran());await 1;await 1;await 1`,
  `var s="al";Promise[s+"l"]([{then(r){ran();r()}}]);await 1;await 1;await 1`,
  `var s="ne";function*g(){ran()};g()[s+"xt"]()`,
  `var s="retu";function*g(){try{yield 1}finally{ran()}};var i=g();i.next();i[s+"rn"]()`,
  `var s="for";new Uint8Array(2)[s+"Each"](()=>ran())`,
  `var s="setInt",v=new DataView(new ArrayBuffer(8));v[s+8](0,{valueOf(){ran();return 1}})`,
  `var s="construct",F=(()=>1)[s+"or"];globalThis.go=()=>ran();F("go()")()`,
  `var s="proto";Array[s+"type"].go=()=>ran();[].go()`,
  `var s="go";Math.go=()=>ran();Math[s+""]()`,
  `var s="go";Math[s+""]=()=>ran();Math.go()`,
  `var s="valueO";({valueOf(){ran()}})[s+"f"]()`,
  `var s="toStr",o=Function.prototype;(function(){ran()})[s+"ing"]();o.go=()=>ran();(()=>1).go()`,
  `var s="ma";Math[s+"x"].go=()=>ran();Math.max.go()`,
  `var s="ma";Math.max.go=()=>ran();Math[s+"x"].go()`,
  `for(var n of ["map","filter"])Array.prototype[n].go=()=>ran();[].map.go()`,
  `var s="ma";Object.defineProperty(Math[s+"x"],"go",{get(){ran()}});Math.max.go`,
  `var s="ma";Object.assign(Math[s+"x"],{go:()=>ran()});Math.max.go()`,
];

describe("#10161 keys of built-ins that the file does not spell", () => {
  it.each(Object.entries(LEAVES))("keeps the layout of what a built-in object holds: %s", (_name, use) =>
    check(program(use), ["P"]),
  );

  it.each(RUNS)("knows what runs in Node: %s", async (code) => {
    const { wrong, calls } = await comparedWithNode(code);
    expect(wrong).toEqual([]);
    expect(calls).toBeGreaterThan(0);
  });
});
