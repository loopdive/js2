// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { finalIr } from "../scripts/annotate-ir.mts";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { withForcedMisses } from "../src/shared/contracts/forced-misses.js";
import { type Backend, buildNumberProgram } from "./helpers/number-programs.js";
import { expectedTexts, textProgram } from "./helpers/text-programs.js";

const cases = {
  "a method and literal keys share one receiver and one argument evaluation": `
    let log="";
    const obj={tag:"ok", get read(){log+="G";return function(i){log+=this.tag;return {rows:[i]};};}};
    function arg(){log+="A";return 42;}
    const v=((o,i)=>o.read(i)["rows"][0])(obj,arg());
    return log+v;`,
  "all arguments before the first getter and key conversion": `
    let s="";
    const table={get prop(){s+="G";return {x:"abc"};}};
    const key={toString(){s+="K";return "x";}};
    function note(value,mark){s+=mark;return value;}
    const n=((p,k,unused)=>p.prop[k].length)(note(table,"T"),note(key,"I"),note(0,"U"));
    return s+n;`,
  "evaluate repeated and reordered parameters just once": `
    let s="";
    function arg(x){s+=x;return x;}
    const x=((k,p)=>p[k][k])(arg("a"),{a:{a:42}});
    return s+x;`,
  "the receiver of a proxy and its getter is preserved": `
    let s="";
    const a=new Proxy({get x(){s+="g";return this.y;},y:["a"]},
        {get(t,k,r){s+=k;return Reflect.get(t,k,r);}});
    const n=((p,k)=>p.x[k].length)(a,0);
    return s+n;`,
  "string choices check the complete index and evaluate it once": `
    let count=0;
    function pick(i){return ["a","b","c"][(count++, +i)];}
    let s="";
    for(const i of [0,-0,1,2,-1,3,1.5,NaN,Infinity,4294967296]) s+=pick(i)+",";
    return s+count;`,
  "a constant tail runs only after every argument and the preceding getter": `
    let log="";
    const item={get 0(){log+="I";return 7;}};
    const t={get row(){log+="R";return item;}};
    function arg(){log+="A";}
    const n=((p,s,x)=>p[s][0])(t,"row",arg());
    return log+n;`,
  "string and numeric literal keys retain proxy traps and their receivers": `
    let log="";
    const t=new Proxy({x:["ok"]},{get(a,k,recv){log+=k+(recv===t);return a[k];}});
    return ((p)=>p["x"][0])(t)+log;`,
  "a computed key that refers to a parameter still runs in its own scope": `
    let i=2;
    const value=((p,i)=>p[++i])(["a","b","c","d"],0);
    return value+i;`,
  "an instance and an array are valid arguments": `
    class Box { constructor(x){this.items=[x];} }
    const a=((p,k)=>p.items[k].length)(new Box("abc"),0);
    return ""+a+((p)=>p.length)([1,2]);`,
  "other arrows keep defaults, captures, optional reads and spread": `
    const k="z";
    const p={z:"ok"};
    return ((x,y=k)=>x[y])(p)+((x)=>x[k])(p)+((x)=>x?.z)(null)+((x)=>x.z)(...[p]);`,
  "an argument can prevent a throwing read": `
    let s="";
    const t={get x(){s+="x"; throw "getter";}};
    function fail(){throw "argument";}
    try { ((p,k)=>p.x[k])(t,fail()); } catch(e) { s+=e; }
    try { ((p,k)=>p.x[k])(t,0); } catch(e) { s+=e; }
    return s;`,
};
const source = textProgram("", Object.values(cases));
const expected = expectedTexts(source, Object.keys(cases).length);
function closure(backend: Backend, access: string) {
  const { ir } = finalIr("arrow.js", `export function run(p,k){return ((o,s)=>${access})(p,k);}`, backend);
  return ir.functions.some((fn) => fn.name === "run" && functionContents(fn).ofKind("closure.new").length > 0);
}

describe.each<Backend>(["wasmgc", "linear"])("#10322 immediate member reads (%s)", (backend) => {
  it.each(["o.list[s].length", "o[s][0]", 'o["list"][s][1]', 'o.read(s)["rows"][0]'])(
    "omits the closure for %s and preserves forced fallback",
    (access) => {
      expect(closure(backend, access)).toBe(false);
      expect(withForcedMisses({ every: 1, first: 0 }, () => closure(backend, access))).toBe(true);
    },
  );
  it("reads a live export only after evaluating later arguments", async () => {
    const program = typedEntryProgram(
      `import * as ns from "./pkg.mjs";
      export function run(n){return Number(((p,k)=>p.entries[k].length)(ns,ns.change(n)));}`,
      [{ name: "run", arity: 1 }],
    );
    const pkg = `export let entries={a:""};
      export function change(n){ entries={a:n===1?"abc":"ok"};return "a";}`;
    const build = await compilePreparedBenchmark(
      { ...program, files: { ...program.files, "pkg.mjs": pkg } },
      { target: backend === "wasmgc" ? "standalone" : "linear" },
    );
    if (!build.ok) throw Error(build.error);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(build.binary as BufferSource));
    (exports.__module_init as (() => void) | undefined)?.();
    const run = exports.run as (n: number) => number;
    expect([run(1), run(2)]).toEqual([3, 2]);
  }, 90000);
  const results = buildNumberProgram(source, backend).then(({ value, run }) => [
    value,
    ...expected.slice(1).map(() => run()),
  ]);
  it.each(Object.keys(cases))("%s", async (name) => {
    const i = Object.keys(cases).indexOf(name);
    expect((await results)[i]).toBe(expected[i]);
  });
});
