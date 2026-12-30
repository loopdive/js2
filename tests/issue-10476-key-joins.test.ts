// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { expected, runProgram } from "./helpers/prepared-program-answers.js";

import { render, join } from "./helpers/nested-builders.js";

const probe = "js.object.try-joined-key-length";
const examples = {
  "nonempty UTF-16 names": "return join(false,{a: true, '🌐': 1, longer: 0}).length;",
  "empty keys and array indices": "return join(false,{'':1,a:1,b:0}).length*10+join(false,{b:1,'':1,2:true}).length;",
  "accessor deletes its successor once":
    "let calls=0; const o={get a(){calls++;delete this.next;return true},next:1};return join(false,o).length+calls*10;",
  "prototype contributes a key": "const o=Object.create({parent:true});o.own=1;return join(false,o).length;",
  "constructed records and literal tables":
    "function Pair(v){this.value=v;this.next=null;}return join(false,new Pair(1)).length*10+join(false,{x:1,y:0}).length;",
  "throwing getter":
    "let calls=0; const o={a:1,get b(){calls++;throw 7;}};try{return join(false,o).length}catch(e){return calls*10+e;}",
  "falsy and truthy symbol values":
    "const k=Symbol(),o={a:1,[k]:false,bb:1};const n=join(false,o).length;o[k]=1;return 10*n+join(false,o).length;",
  "a symbol getter must never run":
    "let n=0;const o={a:1,get [Symbol()](){n++;return 1}};return join(false,o).length+n*10;",
  "non-enumerable data": "const o={a:1};Object.defineProperty(o,'hidden',{value:true});return join(false,o).length;",
  "empty table, nulls and falsy values":
    "return join(false,{}).length+join(false,{a:null,b:0,c:undefined,d:NaN,e:'',f:false,g:{}}).length;",
};
const withSymbol =
  "const o={a:1, [Symbol()]:true};Object.defineProperty(o,'hidden',{value:true});return join(false,o).length;";
const withProxy = "let n=0;const o=new Proxy({a:1,bb:1},{get(t,k){n++;return t[k]}});return join(false,o).length+n*10;";
describe.each(["standalone", "linear"] as const)("joined keys on %s", (target) => {
  async function check(body: string, active: boolean, builder = render, force = false) {
    const source = builder + join + "export function run(){" + body + "}";
    const program = typedEntryProgram(source, [{ name: "run", arity: 0 }]);
    const { values, binary } = await runProgram(program, ["run"], {
      target,
      preserveNames: true,
      ...(force ? { forcedMisses: { every: 1, first: 0 } } : {}),
    });
    expect(values).toEqual([expected(source)]);
    expect(binary.includes(probe)).toBe(active);
    if (active) expect(binary.includes("js.object.try-joined-keys")).toBe(false);
  }
  for (const [name, body] of Object.entries(examples)) it(name, () => check(body, true), 60000);
  // A symbol on the receiver does not change the type of the keys yielded by for-in.
  // The emitted probe must decline that receiver before counting the symbol.
  it("falls back on a symbol and skips the hidden key", () => check(withSymbol, true), 60000);
  it("skips the same keys with forced misses", () => check(withSymbol, false, render, true), 60000);
  it("proxy observes one read per key", () => check(withProxy, false), 60000);
  const keyLoop = 'for (part in x) x[part] && (text && (text += " "), text += part);';
  const sample = "return join(false,{a:true,bb:true,ccc:false}).length;";
  it(
    "includes the existing prefix",
    () => check(sample, true, render.replace(keyLoop, '{text+="prefix";' + keyLoop + "}")),
    60000,
  );
  it("keeps the ordinary loop when forced", () => check(sample, false, render, true), 60000);
  it("does not change returned text", () => check(sample.replace(".length", '==="a bb"?1:0'), false), 60000);
  for (const [name, builder] of Object.entries({
    "a two-unit separator": render.replace('text += " "', 'text += "--"'),
    "a captured last key": render.replace("return text;", 'if(part==="ccc")text+="!";return text;'),
    "an extra mutation": render.replace(keyLoop, keyLoop.replace("text += part", "text += part,delete x.bb")),
    "another operand": render.replace(keyLoop, keyLoop.replace("text += part", 'text += "name"')),
  }))
    it("retains " + name, () => check(sample, false, builder), 60000);
});
