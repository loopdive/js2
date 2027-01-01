// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it, expect, describe } from "vitest";
import {
  numberProgramSource,
  buildNumberProgram,
  expectedNumber,
  type NumberProgram,
} from "./helpers/number-programs.js";
import { watFunction } from "./helpers/wat-functions.js";
const cases: Record<string, NumberProgram> = {
  "recursive identity through a callback": [
    `function factory(n) {
       function self(x){n++;return x?self(x-1):()=>()=>self;}
       function read(){return n;}
       return [self,read];
    }`,
    `const a=factory(1),b=factory(5),f=a[0],g=f.call(b,2),h=b[0](1),untyped=f("");
     f.tag=7;return g()()===f && untyped()()===f && h()()!==f && g()().tag===7 ? a[1]()*100+b[1]() : -1;`,
  ],
  "a nested recursive declaration retains both original functions": [
    `function factory(n) {
       function outer(q){
         function inner(k){return k?inner(k-1):[outer,inner,n++];}
         return q?outer(q-1):inner;
       }
       return outer;
     }`,
    `const f=factory(4),a=f(2),b=f(""),x=a(""),y=b(2);
     return x[0]===f && y[0]===f && x[1]===a && y[1]===b && a!==b ? x[2]*10+y[2] : -1;`,
  ],
  "recursive binding replaced after publication": [
    `function factory(n) {
       function self(k){return k?self(k-1):()=>self;}
       function change(next){self=next;}
       return [self,change];
     }`,
    `const a=factory(1),b=factory(3),f=a[0],g=f(2);a[1](b[0]);
     return g()===b[0] && f(1)()===b[0] && f!==g() ? 23 : -1;`,
  ],
  "private recursive environment with nested call": [
    `function factory(n) {
       function a(k){return k ? b(k-1) : n++;}
       function b(k){return k ? a(k-1) : n--;}
       return [()=>a(2),()=>b(4)];
     }`,
    `const a=factory(3),b=factory(8);return a[0]()+10*b[1]()+100*a[1]()+1000*b[0]();`,
  ],
  "separate activations across three levels": [
    `function factory(n) {
       function step(x){ n+=x;return n; }
       function pair(k){ return [()=>()=>step(k),()=>step(1)]; }
       return pair;
     }`,
    `const x=factory(3),y=factory(5),a=x(4),b=y(7),c=x(9);
      return a[0]()()+b[0]()()*10+c[1]()*100+a[0]()()*1000;`,
  ],
  "nested assignment through sibling": [
    `function factory(n) {
       function step(x){ return n+x; }
       function give(){ return ()=>()=>step(3); }
       function edit(){ return ()=>{ step=x=>x*n; }; }
       return [give(),edit()];
     }`,
    `const a=factory(2),b=factory(5),get=a[0](),original=get(); a[1]();
     return original+get()*10+b[0]()()*100;`,
  ],
  "identity through local callback and returned closure": [
    `function factory(n) {
       function target(x){return x+n;}
       function reader(){return ()=>target;}
       return [reader,()=>reader(),target];
     }`,
    `const a=factory(3),b=factory(3),f=a[0]()();f.extra=4;
     return f===a[1]()() && a[2]===f && f!==b[1]()() ? a[2].extra+f(8) : -1;`,
  ],
  "typed forwarding of two exposed functions": [
    `function factory(n) {
  function target(a){return a+n++;}
  function other(a,b){return a+b*n++;}
  function read(k){return ()=>[target(k),other(k,3),target,other];}
  return [read,target,other];
}`,
    `const f=factory(4),g=factory(9),r=f[0](5),a=r(),b=g[0](6)(),c=r();
return a[2]===f[1] && a[3]===c[3] && b[3]===g[2] && b[2]!==a[2] ? a[0]+b[1]*10+c[0]*100+c[1]*1000:-1;`,
  ],
  "published chain in reverse dependency order": [
    `function factory(n) {
       function first(){return ()=>middle();}
       function middle(){return last;}
       function last(k){return n+=k;}
       return [first,middle,last];
    }`,
    `const a=factory(1),b=factory(3),get=a[0](),v=get();v.tag=7;
     return v===a[2] && a[1]().tag===7 && b[0]()()!==v ? v(2)+get()(4)*10+b[2](4)*100 : -1;`,
  ],
  "later function replaced through closure": [
    `function factory(n) {
      function get(){return ()=>target;}
      function replace(x){target=x;}
      function target(){return n;}
      return [get,replace,target];
    }`,
    `const p=factory(9),q=factory(1),r=p[0](),v=r();p[1](q[2]);
      return r()===q[2] && v===p[2] ? r()()+10*v() : -1;`,
  ],
  "mixed order": [
    `function factory(n) {
  function early(a){return target(a,2);}
  function target(a,b){n+=a;return n*b;}
  function late(a,b,c){return target(a,b)+c;}
  return x=>early(x)+late(x,3,7);
 }`,
    `const f=factory(3),g=factory(6);return f(4)+g(7)*100+f(1);`,
  ],
  "forwarded further": [
    `function factory(n) {
  function target(a,b){n+=a;return n*b;}
  function note(x){return ()=>target(x,2);}
  function late(x,y,z){return target(x,y)+z;}
  return [note,x=>late(x,3,7)];
 }`,
    `const v=factory(3),f=v[0](4);return v[1](6)+f()*100+f();`,
  ],
  "reassigned between calls": [
    `function factory(n) {
  function target(a,b){n+=a;return n*b;}
  function read(x){return target(x,2);}
  function change(){target=(a,b)=>a-b;}
  return [x=>read(x),change];
 }`,
    `const v=factory(3),first=v[0](4);v[1]();return v[0](6)+first*100;`,
  ],
  "public identity": [
    `function factory(n) {
   function target(a,b){n+=a;return n*b;}
   function later(x){return x?target:null;}
   return [target,x=>later(x)];
 }`,
    `const v=factory(3),w=factory(4),f=v[1](1);f.extra=12;return (v[0]===f && w[0]!==f && v[0].extra===12 && f.length===2)?f(3,5):-1;`,
  ],
  "two back edges share one published binding": [
    `function factory(n) {
       function hub(x){n++;return x>0?left(x-1,2):right(-x,3,4);}
       function left(x,b){return x?hub(x-1):n+b;}
       function right(x,b,c){return x?hub(x):n+b+c;}
       return [hub,left,right];
     }`,
    `const a=factory(3),b=factory(7);
     if(a[0]===b[0]||a[1].length!==2||a[2].name!=="right")return -1;
     return a[0](3)+b[1](2,7)*100+a[2](2,4,5)*10000;`,
  ],
  "mutual recursion": [
    `function factory(n){
  function even(x){return x?odd(x-1,2):n;}
  function odd(x,k){return x?even(x-1):n+k;}
  function later(x,y,z){return odd(x,y)+even(z);}
  return x=>later(x,3,x+1);
 }`,
    `const f=factory(7),g=factory(11);return f(4)*100+g(3);`,
  ],
  "early call and closure": [
    `function factory(n){
   const initial=call(n);
   function call(x){return target(x,2);}
   function target(x,b){return x+b;}
   function follow(a,b,c){return target(a,b)+c;}
   return x=>call(x)+follow(x,3,initial);
 }`,
    `const v=factory(3);return v(6)+v(5)*100;`,
  ],
};
describe.each(["wasmgc", "linear"] as const)("%s", (backend) => {
  it.each(Object.entries(cases))("%s", async (name, p) => {
    const s = numberProgramSource(p),
      expected = expectedNumber(s);
    const b = await buildNumberProgram(s, backend, false, { emitWat: true });
    expect(b.value).toBe(expected);
    expect(b.run()).toBe(expected);
    if (backend === "wasmgc" && name === "recursive identity through a callback") {
      // Both versions must survive the rewrite. The empty string takes
      // the general branch, the numbers take the specialized branch.
      expect(b.wat!).toContain("$factory__closure_0$guessed");
      expect(b.wat!).toContain("$factory__closure_0$general");
      // Only n and the two published functions need storage.
      expect(watFunction(b.wat!, "factory").match(/\bstruct\.new\b/g)).toHaveLength(3);
    }
    if (backend === "wasmgc" && name === "published chain in reverse dependency order") {
      // Only n and three distinct published functions.
      expect(watFunction(b.wat!, "factory").match(/\bstruct\.new\b/g)).toHaveLength(4);
    }
    if (backend === "wasmgc" && name === "typed forwarding of two exposed functions") {
      // Only n needs a mutable cell alongside the three closures.
      const body = watFunction(b.wat!, "factory");
      expect(body.match(/\bstruct\.new\b/g)).toHaveLength(4);
    }
    if (backend === "linear" && name === "typed forwarding of two exposed functions") {
      // read(k) passes its environment on to the callback (#10920). The two
      // references in it must fit next to each other without tagging either.
      // k is a plain number: nothing in the function is tagged.
      const body = watFunction(b.wat!, "factory__body_0__closure_2__closure_3");
      expect(body).toContain("i32.load offset=16");
      expect(body).toContain("i32.load offset=20");
      expect(body).toContain("f64.load offset=24");
      expect(body).not.toContain("i64.load");
    }
    if (backend === "wasmgc" && name === "two back edges share one published binding") {
      // Both leaves can capture the same cell for hub. The hub itself
      // captures its two already initialized siblings by value.
      expect(watFunction(b.wat!, "factory").match(/\bstruct\.new\b/g)).toHaveLength(5);
    }
    if (backend === "wasmgc" && name === "mutual recursion") {
      // Only the back edge needs a cell. Both later and the returned
      // callback carry the initialized values directly.
      const body = watFunction(b.wat!, "factory");
      expect(body.match(/\bstruct\.new\b/g)).toHaveLength(5);
      expect(body.match(/\bstruct\.set\b/g)).toHaveLength(2);
    }
  });
});
