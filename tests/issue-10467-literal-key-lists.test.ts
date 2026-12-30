// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { buildNumberProgram, expectedNumber, numberProgramSource, seen } from "./helpers/number-programs.js";

// a, i and q collide at capacity eight. A key list can be shared, but never its corresponding values.
const helpers = `
function make(n) { return {a:n, i:n+1, q:n+2}; }
function drop(o,k) { delete o[k]; }
function list(o) { let text=""; for(const k in o) text+=k+o[k]; return text; }
`;
const cases = {
  "nested walks, getters and changing values": `
    const o=make(1), other=make(4);
    out.push(list(o)); o.i=8; out.push(list(o));
    Object.defineProperty(o,"a",{get(){return list(other);}});
    for(const k in o) out.push(k, o[k], list(other));
    for(const k in other) { out.push(k); drop(other, "i"); }
    out.push(list(Object.freeze(make(3))));
  `,
  "deletion of a known name": `
    const o=make(5);
    delete o.i; o.y=4;
    out.push(list(o));
  `,
  "numeric keys and competing layouts": `
    out.push(list(make(2)),list({z:1, 2:2, a:3, 1:4}));
    out.push(list({a:1, i:2}),list({i:1, a:2}));
  `,
  "hidden names, replacements, deletions and order": `
    const o=make(2);
    Object.defineProperty(o,"i",{enumerable:false}); out.push(list(o));
    Object.defineProperty(o,"i",{enumerable:true}); out.push(list(o));
    drop(o,"a"); o.a=9; out.push(list(o));
    drop(o,"i"); o.y=7; out.push(list(o));
    drop(o,"q"); o[1]=5; out.push(list(o));
    delete o[1]; o[Symbol("q")]=4; out.push(list(o));
    o.more=8; out.push(list(o));
  `,
  "prototypes and proxies": `
    const o=make(5);
    Object.setPrototypeOf(o,{extra:9}); out.push(list(o));
    Object.setPrototypeOf(o,null); out.push(list(o));
    const p=new Proxy(o,{ownKeys(){return ["q","a","i"];}});
    out.push(list(p));
    Object.prototype.late=6; out.push(list(make(4))); delete Object.prototype.late;
  `,
};
describe.each(["wasmgc", "linear"] as const)("#10467 guarded literal key lists (%s)", (backend) => {
  for (const [name, body] of Object.entries(cases)) {
    it(name, async () => {
      const source = numberProgramSource(seen(helpers, body));
      const { value, wat } = await buildNumberProgram(source, backend, false, { emitWat: true });
      expect(value).toBe(expectedNumber(source));
      if (backend === "wasmgc") {
        expect(wat?.includes("literalKeyList3")).toBe(name !== "deletion of a known name");
        // No vector for the numeric keys or either of the two competing layouts.
        if (name === "numeric keys and competing layouts") expect(wat?.match(/literalKeyList[24]/)).toBeNull();
      }
    });
  }
});
