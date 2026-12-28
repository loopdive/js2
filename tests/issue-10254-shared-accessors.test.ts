// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { subscribePreparedIrProgram } from "../src/ir/prepared-program/program-observation.js";
import { forEachInstrDeep } from "../src/ir/core/nodes.js";

const keys = ["alpha", "beta", "gamma", "delta", "epsilon", "theta", "iota", "kappa"];
const entries = keys
  .map(
    (key) => `
  get ${key}(){try{return this.read("${key}")+offset;}finally{calls++;}}
  set ${key}(value){try{this.write("${key}",value+offset);}finally{calls++;}}
`,
  )
  .join("\n");

const source = `
let calls=0;
function build(offset){
  class Data {
    constructor(){this.values=Object.create(null);}
    read(k){return this.values[k];}
    write(k,v){this.values[k]=v;}
    ${entries}
    get odd(){return this.read("alpha")-offset;}
    get alternate(){return this.read("alpha")+calls;}
  }
  return Data;
}
const names=${JSON.stringify(keys)};
export function run(index){
  calls=0;
  const A=build(1),B=build(12);
  const a=new A(),b=new B();
  const key=names[index%names.length];
  const get=Object.getOwnPropertyDescriptor(A.prototype,key).get;
  const other=Object.getOwnPropertyDescriptor(A.prototype,names[(index+1)%names.length]).get;
  if(get===other || get===Object.getOwnPropertyDescriptor(B.prototype,key).get)return -1;
  if(get.name!=="get "+key || get.length!==0)return -2;
  a[key]=index;
  b[key]=index;
  const result=a[key]+b[key]+get.call(b);
  if(calls!==5)return -3;
  const bad={ read(k){throw k;} };
  try {get.call(bad);return -4;} catch(e){if(e!==key || calls!==6)return -5;}
  a.alpha=10;
  return result*100+a.odd+a.alternate;
}
`;

it("keeps receiver, identity, names, lexical values and finally effects when accessor code is shared", async () => {
  const counts = new Map<string, number>();
  const stop = subscribePreparedIrProgram(({ phase, program }) => {
    if (phase !== "prepared") return;
    for (const fn of program.ir.functions)
      for (const b of fn.blocks)
        for (const i of b.instrs)
          forEachInstrDeep(i, (op) => {
            if (op.kind !== "closure.new" || !op.captureFieldTypes.some((t) => t.kind === "string")) return;
            const id = op.liftedFunc.name;
            counts.set(id, (counts.get(id) ?? 0) + 1);
          });
  });
  const result = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 1 }]), {
    target: "standalone",
  }).finally(stop);
  if (!result.ok) throw Error(result.error);
  const mod = await WebAssembly.compile(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(mod)).toEqual([]);
  const { exports } = await WebAssembly.instantiate(mod, {});
  const fns = exports as Record<string, (i?: number) => number>;
  fns.__module_init?.();
  const native = Function('"use strict";' + source.replace("export function run", "function run") + ";return run;")();
  for (let i = 0; i < keys.length; i++) {
    const expected = native(i);
    expect(expected).toBeGreaterThan(0);
    expect(fns.run!(i)).toBe(expected);
  }
  expect([...counts.values()].filter((n) => n === keys.length)).toHaveLength(2);
}, 60000);

it("keeps differing global bindings, receivers, captures and per-site literals across identical-looking reads", async () => {
  const text = `
const first = { mark(s){return "a"+s;} }, second = { mark(s){return "b"+s;} };
function make(label){
 let stamp=label;
 class C {
   get x(){ return first.mark("x")+stamp++; }
   get y(){ return first.mark("y")+stamp++; }
   get z(){ return first.mark("z")+stamp++; }
   get w(){ return second.mark("w")+stamp++; }
   get r(){ return first.mark("r")+stamp--; }
 }
 return new C();
}
export function run(index){
 const c=make(index), d=make(index+10);
 const bits=[c.x,d.y,c.z,c.w,c.r,c.y,d.z].join(",");
 return bits==="ax1,ay11,az2,bw3,ar4,ay3,az12"?1:0;
}`;
  const result = await compilePreparedBenchmark(typedEntryProgram(text, [{ name: "run", arity: 1 }]), {
    target: "standalone",
  });
  if (!result.ok) throw Error(result.error);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  const fns = instance.exports as Record<string, (i?: number) => number>;
  fns.__module_init?.();
  expect(fns.run!(1)).toBe(1);
}, 60000);
