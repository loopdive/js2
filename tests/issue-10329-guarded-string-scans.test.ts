// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { calledIntrinsic } from "../src/ir/core/node-questions.js";
import { withForcedMisses } from "../src/shared/contracts/forced-misses.js";
import { buildNumberProgram, type Backend } from "./helpers/number-programs.js";
import { expectedTexts, textProgram } from "./helpers/text-programs.js";

const count = `function stars(s) {
  var n=0;
  for(var i=0;i<s.length;i++) if(s[i]==="*") n++;
  return n;
}`;
const shared =
  count +
  String.raw`
function classify(s){
 let n=0;
 for(let i=0;i<s.length;++i) {
   if(s[i]==="*" || s[i]===";") n+=10;
   if("x" !== s[i]) n++;
 }
 return n;
}
function first(s) {
 for(let i=0;i<s.length;i++) if(s[i]==="*") return i;
 return -1;
}
function units(s) {
 let n=0;
 for(let i=0;i<s.length;i++) n += s[i]==="\ud83d" ? 1 : 0;
 return n;
}
function offset(s,begin) {
 let n=0;
 for(var i=+begin;i<s.length;i++) if(s[i]==="*") n++;
 return n+":"+i;
}`;
const cases = {
  "empty, sliced and joined strings": `let t="";for(let i=0;i<60;i++)t=t+"x*;"; return stars("")+":"+classify(t)+":"+stars(t.slice(2,94));`,
  "short circuit, reversed comparison and early return": `return classify("x;*x")+":"+classify(["*",";","x","**"])+":"+first("x*x")+":"+first(["xx","*"])+":"+first("");`,
  "UTF-16 units including an unpaired surrogate": String.raw`return units("x😀\ud83d")+":"+units(["😀","\ud83d"])+":"+first("😀*");`,
  "start and final index": `return offset("***",1)+","+offset("***",4)+","+offset("***",-1)+","+offset("***",0.5)+","+offset("***",NaN);`,
  "indexed getters may shorten the receiver": `let a=["*","*","*"];Object.defineProperty(a,0,{get(){a.length=1;return "*";}});return ""+stars(a)+":"+a.length;`,
  "proxy traps and repeated length reads": `let log="";const a=new Proxy(["*","x"],{get(t,k){log+=k;return t[k];}});return stars(a)+":"+log;`,
  "inherited, missing and boxed entries": `const a=Object.create({1:"*"});a.length=3;return stars(a)+":"+stars(new String("x**"));`,
  "a missing index resumes once at the inherited getter": `let reads=0;const a=["*","x","x"];delete a[1];const proto={get 1(){reads++;a[2]="*";return "*";}}; Object.setPrototypeOf(a,proto);return stars(a)+":"+reads;`,
  "array elements compare without coercion": `let calls=0;const obj={toString(){calls++;return "*";}};const a=["*",null,undefined,0,false,"**","",obj,"*"];return stars(a)+":"+calls+":"+classify(a);`,
  "non-zero start and end on an array": `return offset(["*","*","x","*"],1)+","+offset(["*"],-1)+","+offset(["*"],0.5);`,
  "sparse arrays, explicit null and descriptors": `const a=["*",null,"*"];a.length=8;return stars(a)+":"+stars(Object.freeze(["*","*","x"]));`,
  "a dense scan stops at capacity after length growth": `const a=["*","*"];a.length=37;return offset(a,0)+":"+offset(a,6)+":"+offset(a,40);`,
  "slices, changing cells and an early return": `const a=["x","a*b".slice(1,2),"x"];const p=first(a);a[1]="";a[2]="*";return p+":"+first(a)+":"+stars(a);`,
  "null throws at the length read": `try{stars(null);return "missed";}catch(e){return e.name;}`,
  "the string method is never invoked": `const old=String.prototype.charCodeAt; String.prototype.charCodeAt=()=>0;const n=stars("**");String.prototype.charCodeAt=old;return ""+n;`,
  "saved read before the loop": `function scan(s){var i=0,n=0;const before=s[i];for(;i<s.length;i++)if(before==="*")n++;return n;}return ""+scan("*xx");`,
  "changing index and receiver": `function read(s){var n=0;for(let i=0;i<s.length;i++){if(s[i]==="*") n++;i++;s="x**";}return n;}return ""+read("**x");`,
  "loose equality and longer literals": `function read(s){let n=0;for(let i=0;i<s.length;i++){if(s[i]=="1")n++;if(s[i]==="**")n+=3;}return n;}return ""+read([1,"**"]); `,
};
const program = textProgram(shared, Object.values(cases));
const expected = expectedTexts(program, Object.keys(cases).length);
const miss = { every: 1, first: 0 };
function versioned(backend: Backend) {
  const src = count + `const rows=["a*b","*x",["*","y"]];export function run(n){return stars(rows[n%3]);}`;
  const { ir } = finalIr("units.js", src, backend);
  return ir.functions.some((fn) => {
    if (!fn.name.startsWith("stars")) return false;
    const c = functionContents(fn);
    return (
      c.ofKind("for.loop").length === 3 &&
      c.ofKind("call").some((i) => calledIntrinsic(i) === "js.object.dense-unit") &&
      c.ofKind("call").some((i) => calledIntrinsic(i) === "js.object.flat-string-unit")
    );
  });
}
describe.each<Backend>(["wasmgc", "linear"])("#10329 guarded string scans on %s", (backend) => {
  it("contains a unit read and the ordinary loop unless forced to miss", () => {
    expect(versioned(backend)).toBe(true);
    expect(withForcedMisses(miss, () => versioned(backend))).toBe(false);
  });
  const results = buildNumberProgram(program, backend).then(({ value, run }) => [
    value,
    ...expected.slice(1).map(() => run()),
  ]);
  it.each(Object.keys(cases))("%s", async (name) => {
    const index = Object.keys(cases).indexOf(name);
    expect((await results)[index]).toBe(expected[index]);
  });
});
