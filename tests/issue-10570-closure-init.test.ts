// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";
import { watFunction } from "./helpers/wat-functions.js";

const programs: Record<string, NumberProgram> = {
  "private chains with different mutable bindings": [
    `function factory(a,b) {
       function left(x){a+=x;return a;}
       function right(x){b-=x;return b;}
       function up(x,y){return left(x+y);}
       function down(x,y){return right(x-y);}
       return x=>up(x,1)*10+down(x,1);
     }`,
    `const f=factory(3,10),g=factory(7,22);return f(1)+g(2)*1000+f(3);`,
  ],
  "different holders and a nested callback": [
    `function split(a,b) {
       function left(x){return ++a+x;}
       function right(x){return --b-x;}
       return [x=>left(x)+right(x),()=>x=>right(x)];
     }`,
    `const pair=split(1,9),late=pair[1]();return pair[0](3)+late(2)*100;`,
  ],
  "observable function identity and replacement": [
    `function make(a,b){
       function left(x){return a+x;}
       function right(x){return b+x;}
       return {left,right,go:x=>left(x)+right(x),change:f=>left=f};
     }`,
    `const p=make(5,6),q=make(12,13);p.left.tag=11;
       if (p.right.tag||q.left.tag||p.left===p.right||p.left===q.left)return -1;
       p.change(q.right);return p.go(4)*100+q.go(7)+p.left(3);`,
  ],
  "private singleton and published sibling with different arity": [
    `function factory(a,b){
      function left(x){a+=x;return a;}
      function right(x,y){b-=x*y;return b;}
      return [x=>left(x)+right(x,3),right];
    }`,
    `const pair=factory(3,8),other=factory(0,7);
     const g=pair[1];g.extra=13;
     if(g.name!=="right"||g.length!==2||other[1].extra!==undefined)return -1;
     return pair[0](4)*100+g(3,2)+g.extra;`,
  ],
  "cycles with separate activations after a reentrant call": [
    `function factory(a,b){
       function left(x){return x?right(x-1):a++;}
       function right(x){return x?left(x-1):--b;}
       function hi(x){return left(x)+a;}
       function lo(x){return right(x)+b;}
       return (x,cb)=>hi(x)+cb()+lo(x);
     }`,
    `const f=factory(2,8),g=factory(9,17);return f(3,()=>g(2,()=>1))*100+g(3,()=>0);`,
  ],
};

describe.each(["wasmgc", "linear"] as const)("shared private environments on %s", (backend) => {
  it.each(Object.entries(programs))("%s", async (_, program) => {
    const source = numberProgramSource(program);
    const expected = expectedNumber(source);
    const compiled = await buildNumberProgram(source, backend);
    expect(compiled.value).toBe(expected);
    expect(compiled.run()).toBe(expected);
  });
});

async function references(module: string, body: string) {
  const source = numberProgramSource([module, body]);
  const { wat, value } = await buildNumberProgram(source, "wasmgc", false, { emitWat: true });
  expect(value).toBe(expectedNumber(source));
  return watFunction(wat!, "factory").match(/\bref\.func\b/g)?.length;
}

it("shares two pairs through private callers and keeps the returned function", async () => {
  expect(await references(...programs["private chains with different mutable bindings"]!)).toBe(3);
});

const prefix = `function factory(a,b){
    function left(x){return x+a;}
    function right(x){return x-b;}`;

it("keeps disjoint closures apart", async () => {
  expect(
    await references(prefix + `return [x=>left(x),x=>right(x)];}`, `const p=factory(3,8);return p[0](4)*100+p[1](6);`),
  ).toBe(4);
});
it("shares the private pair inside one escaping holder", async () => {
  expect(await references(prefix + `return x=>left(x)+right(x);}`, `const f=factory(3,8);return f(4)*100+f(6);`)).toBe(
    2,
  );
});

// The two public holders see both leaves, but the left leaf also has a
// redundant path through the first holder. The two sets are still equal.
it("deduplicates overlapping retention paths", async () => {
  const declaration =
    prefix +
    `
    function via(x,y){return left(x+y);}
    function more(x,y,z){return right(x-y-z);}
    return [x=>left(x)+via(x,2)+more(x,1,1), x=>via(x,3)-more(x,1,2)];
  }`;
  expect(await references(declaration, `const f=factory(3,8);return f[0](4)*100+f[1](6);`)).toBe(5);
});

it("keeps leaves apart if a second holder can keep only one", async () => {
  const declaration =
    prefix +
    `
    function via(x,y){return left(x+y);}
    function more(x,y,z){return right(x-y-z);}
    return [x=>via(x,2)+more(x,1,1), x=>more(x,1,2)];
  }`;
  expect(await references(declaration, `const f=factory(3,8);return f[0](4)*100+f[1](6);`)).toBe(6);
});
