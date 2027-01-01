// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10154: a key such as `name + 5` is a number or a text that ends in a digit. */
import { describe, expect, it } from "vitest";
import { comparedWithNode } from "./helpers/functions-that-run.js";
import { check } from "./helpers/sealed-programs.js";

/** Holds a point under such a key of a function of the language, whose `prototype` or `name` that does not change. */
const program = (use: string): string => `
function P(x) { this.x = x; }
P.prototype.next = function () { return new P(this.x + 1); };
function id(v) { return v; }
function test() {
  var p = new P(1), out = [], name = id("x"), f = id(Math.max), o = id({});
  for (var i = 0; i < 3; i++) p = p.next();
  ${use}
  return out.join() + p.x;
}`;

const LEAVES: Record<string, string> = {
  "a text and a number": `f[name + 5] = p; out.push(f.x5.x);`,
  "a number that can be a text": `f[id(1) + 1] = p; o[id("a") + 1] = p; out.push(f[2].x, o.a1.x);`,
  "an int32 of a loop": `for (var j = 0; j < 3; j++) f[name + j] = p; out.push(f.x0.x, f.x2.x);`,
};

/** Each runs \`ran\` through what such a key finds. */
const RUNS: readonly string[] = [
  `var o={},s="x";o[s+5]=()=>ran();o.x5()`,
  `var o={},s="x";o[s+5]=()=>ran();o[s+5]()`,
  `var o={},s="x";o[s+5]=()=>ran();for(var k in o)o[k]()`,
  `var o={},s="x";o[s+5]=()=>ran();o[Object.keys(o)[0]]()`,
  `var o={},s="x";o[s+5]=()=>ran();Object.values(o)[0]()`,
  `var o={},s="x";o[s+5]=()=>ran();var {x5}=o;x5()`,
  `var o={},s="x";o[s+5]=()=>ran();({...o}).x5()`,
  `var o={},s="";o[s+5]=()=>ran();o[5]()`,
  `var o={},s=1;o[s+5]=()=>ran();o["6"]()`,
  `var o={x5(){ran()}},s="x";o[s+5]()`,
  `var o={get x5(){ran()}},s="x";o[s+5]`,
  `var o={set x5(v){ran()}},s="x";o[s+5]=1`,
  `var o=Object.create({x5(){ran()}}),s="x";o[s+5]()`,
  `var o={x5:null},s="x";Object.defineProperty(o,s+5,{get(){ran()}});o.x5`,
  `var o=[()=>ran()],s="";o[s+0]()`,
  `var o=[],s="x";o[s+5]=()=>ran();o.x5()`,
  `var o=new Uint8Array(2),s="x";o[s+5]=()=>ran();o.x5()`,
  `var o={x5:1},s="x";delete o[s+5];if(o.x5===undefined)(()=>ran())()`,
  `Object.prototype.x5=()=>ran();var s="x";({})[s+5]();delete Object.prototype.x5`,
  `String.prototype.x5=()=>ran();var s="x";"a"[s+5]()`,
  `var s="",t="abc";if(t[s+1]==="b")(()=>ran())()`,
  `var s="log1";Math[s+0]=()=>ran();Math.log10()`,
  `var s="log1",f=Math[s+0];if(f(100)===2)(()=>ran())()`,
  `var s="",a=[1];Array.prototype[s+1]=()=>ran();a.length=2;a.forEach(v=>v);a[1]();delete Array.prototype[1]`,
  `var s="",f=Math.max;f[s+0]=()=>ran();Array.prototype.forEach.call(f,g=>g&&g())`,
  `var s="",f=Math.max;f[s+0]=()=>ran();(g=>g())(...Array.from(f))`,
  `var s="",f=Math.max;f[s+0]=()=>ran();((g,h)=>g()).apply(null,f)`,
  `var s="";Array[s+5]=()=>ran();class A extends Array{};A[5]()`,
  `var s="";Function.prototype[s+5]=()=>ran();(()=>1)[5]();delete Function.prototype[5]`,
  `var s="x";class A{[s+5](){ran()}};new A().x5()`,
  `var s="x",o={[s+5]:()=>ran()};o.x5()`,
  `var s="x",o={},n=-1;o[s+(n|0)]=()=>ran();o["x-1"]()`,
  `var o={},s="to",n="String";o[s+n+5]=1;o[s+n]=()=>{ran();return ""};""+o`,
  `Math.max[0]={toString(){ran()}};Array.prototype.join.call(Math.max,"-")`,
  `Math.max[0]={toString(){ran()}};Array.prototype.toLocaleString.call(Math.max)`,
  `Math.max[0]={valueOf(){ran()}};Object.defineProperty(Math.max,"length",{value:1});new Uint8Array(2).set(Math.max)`,
  `Math.max[0]={toString(){ran()}};String.raw({raw:Math.max},1)`,
  `var o={xundefined(){ran()}},s="x";switch([2][0]){case 1:var i=5;break;case 2:o[s+i]()}`,
];

describe("#10154 keys that end in a digit", () => {
  it.each(Object.entries(LEAVES))("keeps the layout of a class whose constructor gets one: %s", (_name, use) =>
    check(program(use), ["P"]),
  );

  it("lets a class have a method of such a name", () =>
    check(
      `class A { constructor(v) { this.v = v; } ["get" + 2]() { return this.v; } }
       class B extends A { ["get" + 2]() { return "b" + super.get2(); } last() { return this.get2(); } }
       function test() { return [new A("a").get2(), new A(1).get2(), new B(3).get2(), new B(4).last(), new A(1).get3].join(); }`,
      ["A", "B"],
    ));

  it.each(RUNS)("knows what runs in Node: %s", async (code) => {
    const { wrong, calls } = await comparedWithNode(code);
    expect(wrong).toEqual([]);
    expect(calls).toBeGreaterThan(0);
  });
});
