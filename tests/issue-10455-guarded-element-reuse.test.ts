// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { irOrdinaryObjectCallableDeclaration } from "../src/ir/runtime/ordinary-object-callables.js";
import { withForcedMisses } from "../src/shared/contracts/forced-misses.js";
import { type Backend, buildNumberProgram } from "./helpers/number-programs.js";
import { expectedTexts, textProgram } from "./helpers/text-programs.js";

const scan = `
function pick(a, start) {
  let n = 0;
  for(let i=+start; i<3; i++) if(a[i]) n=+a[i];
  return n;
}`;
const cases = {
  "truthy and falsy elements": `
    return ""+pick([5,0,null],-0)+pick([0,2,7],0)+pick([null,false,undefined],0);`,
  "a short circuit in an expression": `
    function last(a) {
      let n=0;
      for(let i=0;i<3;i++) a[i] && (n=+a[i]);
      return n;
    }
    return ""+last([4,3,null])+last({1:5});`,
  "negative and fractional keys": `
    return ""+pick([4,0,0],-0.5)+pick([4,0,0],0.5)+pick([4,0,0],-1);`,
  "a getter changes the second result": `
    let calls=0;
    const a=[0];
    Object.defineProperty(a,0,{get(){return ++calls;}});
    return ""+pick(a,0)+calls;`,
  "a proxy observes a short circuit and a second read": `
    let calls=0;
    const p=new Proxy([0,1,0],{get(t,k){calls++;return t[k]*calls;}});
    return ""+pick(p,0)+calls;`,
  "holes after shrink inherit": `
    const a=[1,2,3];
    a.length=1;
    Object.setPrototypeOf(a,{2:8});
    return ""+pick(a,0);`,
  "a repeated read throws": `
    let count=0;
    const a={get 1(){if(count++)throw 9;return 1;}};
    try {return ""+pick(a,0);}catch(e){return ""+e+count;}`,
  "a subsequent iteration sees writes": `
    const a=[1,2,3];
    Object.defineProperty(a,1,{get(){a[2]++;return 1;}});
    return ""+pick(a,0);`,
  "different storage": `
    return ""+pick(new Uint8Array([0,1,4]),0)+pick("038",0)+pick(Object.freeze([1,0,4]),0);`,
  "an intervening assignment": `
    const a=[2,3,4];let n=0;
    for(let i=0;i<3;i++) if(a[i]){a[i]=i+5;n=+a[i];}
    return ""+n;`,
  "a different index": `
    const a=[2,3,4];let n=0;
    for(let i=0;i<2;i++) if(a[i]) n=+a[++i];
    return ""+n;`,
};
const names = Object.keys(cases);
const source = textProgram(scan, Object.values(cases));
const expected = expectedTexts(source, names.length);
function probes(backend: Backend) {
  const { ir } = finalIr("input.js", source, backend);
  return ir.functions
    .filter((fn) => fn.name.startsWith("pick"))
    .flatMap((fn) => {
      const ops = functionContents(fn);
      const checks = ops
        .ofKind("call")
        .filter((c) => irOrdinaryObjectCallableDeclaration(c.target)?.feature === "js.object.dense-element");
      expect(checks.length).toBeLessThanOrEqual(1);
      return checks.map((c) => {
        const miss = ops.ofKind("unary").find((op) => op.op === "ref.is_null" && op.rand === c.result);
        return ops.ofKind("if").filter((branch) => branch.cond === miss?.result).length;
      });
    });
}
describe.each<Backend>(["wasmgc", "linear"])("#10455 repeated elements (%s)", (backend) => {
  it("uses one dense check across both reads", () => {
    const reads = probes(backend);
    expect(reads.length).toBeGreaterThan(0);
    expect(new Set(reads)).toEqual(new Set([2]));
    expect(withForcedMisses({ every: 1, first: 0 }, () => probes(backend))).toEqual([]);
  });
  const answers = buildNumberProgram(source, backend).then(({ value, run }) => [
    value,
    ...names.slice(1).map(() => run()),
  ]);
  it.each(names)("%s", async (name) => {
    const i = names.indexOf(name);
    expect((await answers)[i]).toBe(expected[i]);
  });
});
