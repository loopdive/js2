// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { type Backend, buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";
import { finalIr } from "../scripts/annotate-ir.mts";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { calledIntrinsic } from "../src/ir/core/node-questions.js";
import { withForcedMisses } from "../src/shared/contracts/forced-misses.js";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { runProgram } from "./helpers/prepared-program-answers.js";

const rows = "Object.freeze({a:Object.freeze([1]),b:Object.freeze([2]),c:Object.freeze([3])})";
const table = `const data=${rows};`;

function loop(
  declarations: string,
  { before = "", name = '["a","b","c"][i%3]', read = "data[name][0]", answer = "n" } = {},
) {
  return `${declarations}
    export function run(){
      let n=0;
      for(let i=0;i<15;i++){
        const name=${name};
        ${before}
        n+=Number(${read});
      }
      return ${answer};
    }`;
}

function changingRow(row: string, later: string) {
  return loop(
    `function read(){return 9}
 const row=${row}, later=${later};
 const data=Object.freeze({a:row,b:Object.freeze([2]),c:later});`,
    {
      before: `if(i===3)row[0]=6;
 if(i===7)Object.defineProperty(later,"0",{get:read});`,
    },
  );
}

const fixed = loop(table);
const length = loop(table, { read: "data[name].length" });
const nonuniform = loop(table, { name: 'i%2===0 ? "a" : i%3===1 ? "b" : "c"' });
const mutable = changingRow("[1]", "[4]");
const sealed = changingRow("Object.seal([1])", "[4]");
const configurable = changingRow("[1]", 'Object.defineProperty([4],"0",{writable:false,configurable:true})');
const observable = loop(
  `
let calls=0;
const row=Object.freeze({get 0(){calls++;return calls}});
const proxy=new Proxy(row,{get(t,k,r){calls+=10;return t[k]}});
const data=Object.freeze({get a(){calls+=100;return row},b:proxy,c:Object.freeze([7])});`,
  { answer: "n+calls*10000" },
);
const receiver = loop(
  `const first=${rows};
const second=Object.freeze({a:Object.freeze([5]),b:Object.freeze([7]),c:Object.freeze([9])});`,
  { before: "const data=i%2?first:second;" },
);
const replaced = loop(
  "function read(){return [5]} const data={a:Object.freeze([1]),b:Object.freeze([2]),c:Object.freeze([3])};",
  {
    before: `if(i===3)data.a=Object.freeze([10]);
  if(i===6)Object.defineProperty(data,"a",{get:read});`,
  },
);
const missed = `
const data=Object.freeze({a:Object.freeze([null]),b:Object.freeze([5])});
export function run(){
 let n=0;
 for(let i=0;i<12;i++){
  const name=["a","b","absent"][i%3];
  try {n+=Number(data[name][0]);}catch(e){n+=e.name==="TypeError"?10:100;}
 }
 return n;
}`;
const inherited = `
let calls=0;
function readKey(){calls++;return calls%2?"b":"c"}
const table=Object.freeze({a:Object.freeze([3]),b:Object.freeze([5]),c:Object.freeze([7])});
export function run(){
 Object.defineProperty(Array.prototype, 3,{get:readKey,configurable:true});
 let n=0;
 for(let i=0;i<16;i++){
  const key=["a","b","c"][i%4];
  n+=Number(table[key][0]);
 }
 delete Array.prototype[3];
 return n+calls*100;
}`;

function guarded(source: string, backend: Backend) {
  const { ir } = finalIr("data.js", source, backend);
  return ir.functions.some(
    (fn) =>
      fn.name === "run" &&
      functionContents(fn)
        .ofKind("call")
        .filter((c) => calledIntrinsic(c) === "js.object.try-read-fixed-data").length === 2,
  );
}
describe.each<Backend>(["wasmgc", "linear"])("#10359 fixed data paths %s", (backend) => {
  it.each(
    Object.entries({
      fixed,
      mutable,
      observable,
      receiver,
      replaced,
      sealed,
      configurable,
      length,
      missed,
      inherited,
      nonuniform,
    }),
  )(
    "%s",
    async (_, source) => {
      if (source === fixed || source === length) expect(guarded(source, backend)).toBe(true);
      expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
    },
    90000,
  );
  it("does not grow loops without evidence of fixed rows", () => {
    expect(guarded(loop("const data={a:[1],b:[2],c:[3]};"), backend)).toBe(false);
    expect(guarded(loop("const data=Object.freeze({a:[1],b:[2],c:[3]});"), backend)).toBe(false);
  });
  it("declines the nonuniform conditional", () => {
    expect(guarded(nonuniform, backend)).toBe(false);
  });
  it("runs ordinary reads on forced misses", async () => {
    const forcedMisses = { every: 1, first: 0 };
    expect(withForcedMisses(forcedMisses, () => guarded(fixed, backend))).toBe(false);
    const target = backend === "wasmgc" ? "standalone" : "linear";
    const result = await runProgram(typedEntryProgram(observable, [{ name: "run", arity: 0 }]), ["run"], {
      target,
      forcedMisses,
    });
    expect(result.values).toEqual([expectedNumber(observable)]);
  }, 90000);
});
