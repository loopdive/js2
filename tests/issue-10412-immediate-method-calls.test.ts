// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { withForcedMisses } from "../src/shared/contracts/forced-misses.js";
import { modulesAgreeWithNode } from "./helpers/prepared-module-agreement.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";
import { expectedTexts, textProgram } from "./helpers/text-programs.js";

const cases = {
  "arguments precede a getter and are read only once": `
    let log="";
    function mark(v){log+=v;return v;}
    const obj={tag:"T", get f(){log+="G";return function(a,b,c){log+=this.tag+a+b+c;return {x:a+b+c};};}};
    const v=((o,a,b,k,unused)=>o.f(b,a,b)[k].length)(obj,mark("A"),mark("B"),mark("x"),mark("U"));
    return log+v;`,
  "proxy and method receive the original object": `
    let log="";
    const p=new Proxy({f(){return this===p?"ok":"wrong";}},{get(t,k,r){log+=k+(r===p);return t[k];}});
    const v=((o)=>o.f())(p);
    return log+v;`,
  "class instances, primitive receivers and method results": `
    class Box { constructor(x){this.x=x;} read(){return {text:this.x};} }
    const a=((p)=>p.read().text)(new Box("box"));
    const b=((p,s)=>p.concat(s))("hel","lo");
    return a+b+((p,x)=>p.join(x))([1,2],"-");`,
  "a shadowed borrowed method name cannot redirect the call": `
    const p=Array.prototype.slice;
    const obj={tag:"own",call(value){return this.tag+value;}};
    return ((p,x)=>p.call(x))(obj,"!")+p.call(["ok"],0)[0];`,
  "a later argument replaces the function": `
    const obj={n:"new", f(){return "old";}};
    return ""+((o,a)=>o.f(a))(obj,(obj.f=function(v){return this.n+v;},"!"));`,
  "argument, getter and non-callable failures": `
    let log="";
    const obj={get f(){log+="G";throw "getter";}};
    function fail(){throw "arg";}
    try{((o,a)=>o.f(a))(obj,fail());}catch(e){log+=e;}
    try{((o,a)=>o.f(a))(obj,1);}catch(e){log+=e;}
    try{((o)=>o.f())({f:42});}catch(e){log+=e.name;}
    return log;`,
  "captures, optional calls, defaults and spread stay generic": `
    const cap="C", obj={f(x){return x;}};
    return ((o)=>o.f(cap))(obj)+((o,x)=>o.f?.(x))(obj,"O")+
      ((o,x="D")=>o.f(x))(obj,undefined)+((o,x)=>o.f(...x))(obj,["S"]);`,
};
const source = textProgram("", Object.values(cases));
const expected = expectedTexts(source, Object.keys(cases).length);
const miss = { every: 1, first: 0 };

describe.each(["wasmgc", "linear"] as const)("#10412 immediate method calls (%s)", (backend) => {
  it("omits the wrapper only on the fast path", () => {
    const wrapped = () => {
      const body = "export function run(p,s){return ((o,x)=>o.parse(x).type.length)(p,s);}";
      const { ir } = finalIr("method.js", body, backend);
      const run = ir.functions.find((fn) => fn.name === "run")!;
      return functionContents(run).ofKind("closure.new").length;
    };
    expect(wrapped()).toBe(0);
    expect(withForcedMisses(miss, wrapped)).toBe(1);
  });

  it.each([false, true])(
    "agrees with Node when forcing misses is %s",
    async (forced) => {
      await yieldToRpc();
      const build = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 0 }]), {
        target: backend === "wasmgc" ? "standalone" : "linear",
        forcedMisses: forced ? miss : undefined,
      });
      if (!build.ok) throw Error(build.error);
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(build.binary as BufferSource));
      (exports.__module_init as (() => void) | undefined)?.();
      const run = exports.run as () => number;
      Object.keys(cases).forEach((name, i) => expect(run(), name).toBe(expected[i]));
    },
    90000,
  );
});

it("checks the live method export at the call, including an early read on a module cycle", async () => {
  await modulesAgreeWithNode({
    "a.mjs": `import { early } from "./b.mjs";
      export const first=early, n="live";
      export let f=function(x){return "old";};
      export function change(){f=function(x){return this.n+x;};return "!";}`,
    "b.mjs": `import * as a from "./a.mjs";
      export let early;
      try{early=((p)=>p.f())(a);}catch(e){early=e.name;}`,
    "entry.mjs": `import * as a from "./a.mjs";
      var out=a.first+":"+((p,x)=>p.f(x))(a,a.change());`,
  });
}, 90000);
