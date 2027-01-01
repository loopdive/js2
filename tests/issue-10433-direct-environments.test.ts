// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10433) Code identity and captured state are separate, even when both functions have the same signature. */
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const mixed: NumberProgram = [
  `function factory(a,b,c) {
     function plus(n){return a+n;}
     function minus(n){return a-n;}
     function left(n){return n?right(n-1):b;}
     function right(n){return n?left(n-1):b+1;}
     function one(n){return n?two(n-1,2):c;}
     function two(n,k){return n?one(n-1):c+k;}
     return n=>plus(n)*1000+minus(n)*100+left(n)*10+one(n);
   }`,
  `const f=factory(3,5,7),g=factory(4,6,8);return f(3)*10000+g(2)+f(1);`,
];

const programs: Readonly<Record<string, NumberProgram>> = {
  "a version beside a function with the same captures": [
    `function counted(l, n) {
       let calls = 0;
       function sum(k, n) {
         let s = 0;
         calls++;
         for (let i = 0; i < l.length; i++) s = (s + l[i]) * k;
         return n === 0 ? s : s + sum(1, n - 1);
       }
       return sum(2, n) * 10 + calls;
     }
     function chain(l, n) {
       let calls = 0;
       function down(k, n) { calls++; return n === 0 ? l.length * k : 1 + down(k + l[0], n - 1); }
       return down(3, n) * 10 + calls;
     }`,
    `return counted([1, 2, 3], 3) * 1000 + chain([4, 5], 3) + chain([4, 7], 2);`,
  ],
  "an exact pair, a cycle and a private member of a mixed-arity cycle": mixed,
  "different orders of mutable captures and two live activations": [
    `function factory(a,b) {
    function left(n) { a++; return n ? right(n-1) : a - b; }
    function right(n) { b++; return n ? left(n-1) : b + a; }
    return x=>left(x) * 10 + right(x);
  }`,
    `let x=factory(3,8), y=factory(7,2); return x(3)*10000+y(1)*100+x(2);`,
  ],
  "calls across two signatures and through a nested closure": [
    `function make(n){
    function a(x){return x?b(x-1):n;}
    function b(x){return x?c(x-1,2):n+1;}
    function c(x,y){return x?d(x-1,y):y+n;}
    function d(x,y){return x?a(x-1):y-n;}
    return ()=>k=>a(k)+b(k)*2+c(k,3)*10+d(k,4)*100;
  }`,
    `const f=make(7)();return f(4)+f(7);`,
  ],
  "reassignment by a closure and invocation after the write": [
    `function change(x) {
    function a(n){ return n ? b(n-1) : x; }
    function b(n){ return n ? a(n-1) : x+1; }
    function set(){b=()=>x+50;}
    const before=a(3); set();return before*100+a(1);
  }`,
    `return change(8);`,
  ],
  "identity, callback, own properties and an escaping return": [
    `function pair(x) {
    function a(n){return n ? b(n-1): x;}
    function b(n){return n ? a(n-1): x+1;}
    return {a, b, run:()=>a(2)+b(2)};
  }`,
    `const p=pair(4),q=pair(5);p.a.mark=88;
   return (p.a===p.b||q.a===p.a||p.b.mark!==undefined)?-1:p.run()*10+q.run()+[2].map(p.b)[0];`,
  ],
  "a published member of a cycle keeps its own identity, state and metadata": [
    `function factory(x) {
       function a(n){return n?b(n-1):x-3;}
       function b(n){return n?c(n-1):x-5;}
       function c(n){return n?a(n-1):x-7;}
       return {published: c, run: n=>a(n)+b(n)};
     }`,
    `const p=factory(19),q=factory(11);
     p.published.tag=9;
     if(p.published===q.published||q.published.tag!==undefined||p.published.name!=="c")return -1;
     return p.published(4)*1000 + p.run(2)*10 + q.run(4);`,
  ],
  "same object as callee and argument": [
    `function pair(x){
    function a(n){return n===a ? x : x+4;}
    function b(n){return n===b ? x+1 : x+2;}
    return a(a)*100+a(b)*10+b(a)+b(b);
  }`,
    `return pair(2);`,
  ],
  "extra argument effects in order, even after nested direct calls": [
    `function calc(x) {
    let count=0;
    function one(n){return x+n;}
    function two(n){return x-n;}
    return one(++count, two(++count), ++count)*100+two(++count)*10+count;
  }`,
    `return calc(5);`,
  ],
};

describe.each(["wasmgc", "linear"] as const)("direct environments on %s", (backend) => {
  it.each(Object.entries(programs))("%s", async (_name, program) => {
    const source = numberProgramSource(program);
    const answer = expectedNumber(source);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(answer);
    expect(built.run()).toBe(answer);
  });
});

async function checkedWat(program: NumberProgram) {
  const source = numberProgramSource(program);
  const { value, wat } = await buildNumberProgram(source, "wasmgc", false, { emitWat: true });
  expect(value).toBe(expectedNumber(source));
  if (!wat) throw new Error("Missing Wasm text for a direct-call program");
  return wat;
}

it("keeps all direct targets and creates only one environment for four mutually recursive functions", async () => {
  const wat = await checkedWat([
    `function chain(x){
     function f0(a){return a>0?f1(a-1):x;}
     function f1(a){return a>0?f2(a-1):x-1;}
     function f2(a){return a>0?f3(a-1):x-2;}
     function f3(a){return a>0?f0(a-1):x-3;}
     return f0(x);
  }`,
    `return chain(7)+chain(2)+chain(9);`,
  ]);
  const chain = watFunction(wat, "chain");
  expect(chain.match(/\bref\.func\b/g)).toHaveLength(1);
  // The shared closure is already the first argument of each lifted call.
  expect(chain.match(/\bstruct\.new\b/g)).toHaveLength(1);
  const name = (i: number) => "chain__closure_" + i;
  for (let i = 0; i < 4; i++) expect(watCallTargets(wat, watFunction(wat, name(i)))).toContain(name((i + 1) % 4));
});

it("shares the five unary declarations held by one closure and keeps the binary declaration separate", async () => {
  const wat = await checkedWat(mixed);
  const factory = watFunction(wat, "factory");
  expect(factory.match(/\bref\.func\b/g)).toHaveLength(3);
  expect(factory.match(/\bstruct\.new\b/g)).toHaveLength(4);
});

it("keeps an exact pair intact when only one member has the same holder as a third declaration", async () => {
  const wat = await checkedWat([
    `function pair(x,y) {
       function first(n){return n+x;}
       function second(n){return x-n;}
       function third(n){return y+n;}
       return [n=>first(n)*10+second(n)+third(n), n=>second(n)];
    }`,
    `const f=pair(11,5),g=pair(19,3);return f[0](4)+g[0](7)*100+f[1](6);`,
  ]);
  const pair = watFunction(wat, "pair");
  // Two returned functions, one exact environment and the independent third declaration.
  expect(pair.match(/\bref\.func\b/g)).toHaveLength(4);
  const calls = watCallTargets(wat, watFunction(wat, "pair__closure_3"));
  expect(calls).toContain("pair__closure_0");
  expect(calls).toContain("pair__closure_1");
  expect(calls).toContain("pair__closure_2");
});

it("a version of another function with the same captures does not make a function an object", async () => {
  const wat = await checkedWat(programs["a version beside a function with the same captures"]!);
  expect(watFunctionNames(wat)).toContain("counted__body_0__closure_0$constant");
  // The environment of `down` and the cell of `calls`, but no cell for `down` itself.
  expect(watFunction(wat, "chain__body_0").match(/\bstruct\.new\b/g)).toHaveLength(2);
});
