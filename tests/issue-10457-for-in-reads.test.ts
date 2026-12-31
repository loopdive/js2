// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { type Backend, expectSameNumber, seen } from "./helpers/number-programs.js";
import { sharedReadProbeUses, testSharedProbe } from "./helpers/shared-read-probes.js";

const scan = `
function collect(o) {
  var k, s="";
  for(k in o) if(o[k]) s+=k;
  return s+"|"+k;
}
function count(o) {
  let n=0;
  for(const k in o) if(o[k]) n++;
  return n;
}
function values(o) {
  let s="";
  for(const k in o){ const value=o[k];s+=String(value)+"|"; }
  return s;
}`;
const cases = {
  "the full property value": `return values({x:4,y:23,z:"text"})+values({a:false,b:null});`,
  "own values including null and undefined": `
    const o={a:1,b:0,c:false,d:null,e:undefined,f:"x"};
    return collect(o)+count(o);`,
  "an inherited value": `
    const o=Object.create({a:1,b:2});o.b=0;
    return collect(o)+count(o);`,
  "a getter deletes a later key before it is bound": `
    let calls=0;
    const o={get a(){calls++;delete this.b;return 1;},b:2};
    return collect(o)+calls;`,
  "a getter changes the next value": `
    const o={get a(){this.b=1;return 0;},b:0};
    return ""+count(o)+collect(o);`,
  "a getter throws": `
    try {return collect({get x(){throw 7;}});}catch(e){return ""+e;}`,
  "other receivers": `
    return collect("xy")+collect([1,0])+count([0,2])+collect(Object.freeze({x:1}));`,
  "a different receiver": `
    const o={x:1},other={x:0};let s="";
    for(const k in o) if(other[k]) s+=k;
    return s;`,
  "a write before the read": `
    const o={x:1};let s="";
    for(const k in o){o[k]=0;if(o[k]) s+=k;}
    return s;`,
  "the key is reassigned": `
    const o={x:1,y:0};let s="";
    for(var k in o){k="y";if(o[k]) s+=k;}
    return s;`,
};
describe.each<Backend>(["wasmgc", "linear"])("#10457 for-in reads (%s)", (backend) => {
  testSharedProbe(backend, scan, cases, ["collect", "count", "values"], "js.object.try-read-own-data");
  it("leaves array-only enumeration alone", () => {
    const source = scan + "const init={x:1};export function run(){return count([init.x,0])+count([0,2]);}";
    const { ir } = finalIr("input.js", source, backend);
    expect(ir.functions.some((fn) => fn.name.startsWith("count"))).toBe(true);
    expect(sharedReadProbeUses(ir, "count", "js.object.try-read-own-data")).toEqual([]);
  });
  it("visits proxy keys and reads in order", async () => {
    await expectSameNumber(
      seen(
        scan,
        `
      const p=new Proxy({x:1,y:0},{
        get(t,k){out.push("get "+k);return t[k];},
        has(t,k){out.push("has "+k);return k in t;},
        getOwnPropertyDescriptor(t,k){out.push("own "+k);return Reflect.getOwnPropertyDescriptor(t,k);}
      });
      out.push(collect(p));`,
      ),
      backend,
    );
  });
});
