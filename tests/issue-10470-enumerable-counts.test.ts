// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10470) Only an unobserved, order-independent enumeration may be reduced. */
import { describe, expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { runProgram } from "./helpers/prepared-program-answers.js";
import { BACKENDS } from "./helpers/neutral-programs.js";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";

import { watCallTargets, watFunction, watInstructionCount } from "./helpers/wat-functions.js";

const probe = "native-realm:source-objects:js.object.try-count-truthy";
const count = "function count(o) { let n = 0; for (const k in o) if (o[k]) n += 1; return n; }";

const examples = {
  "values, holes and changes": `
    const o = {a: -7, b: true, x: false, c: null, d: undefined, e: "", f: "yes", g: {}, h: NaN, i: -0, 3: 7};
    const a = count(o);
    delete o.a; o.b = 0; o.j = 2;
    const b = count(o);
    return 100*a + 10*b + count(Object.freeze(o));`,
  "hidden keys, symbols and large numbers": `
    const o = {a: 1};
    Object.defineProperty(o, 'd', {value: 1});
    return 100*count(o) + 10*count({x: 1, [Symbol()]: 3}) + count({a: 0n, b: 42n, c: 1e100});`,
  "accessor deletes the next name exactly once": `
    let calls = 0;
    const o = {a: 1, get b(){ calls++; delete this.c; return 3; }, c: 4};
    return count(o) + 10*calls;`,
  "prototype changes between calls": `
    const o = {a: 1};
    const before = count(o);
    Object.prototype.extra = 1;
    const after = count(o);
    delete Object.prototype.extra;
    return before*100 + after*10 + count(o);`,
  "legacy getter obtains the realm root": `
    const proto = ({}).__lookupGetter__('__pro'+'to__').call({});
    proto.extra = 1;
    const total = count({a:1});
    delete proto.extra;
    return total;`,
  "indirect change of the realm root": `
    const root = Object.getPrototypeOf({});
    root.inherited = 1;
    const total = count({a:true, b:0});
    delete root.inherited;
    return total;`,
  "duplicates, indices, aliases and empty objects": `
    const o = {x: 1, x: 0, "0": true, "7": false};
    const alias = o;
    const first = count(o);
    alias.x = "nonempty";
    return 100*first + 10*count(o) + count({});`,
  "arrays and primitives": `return count([1,0,2]) + count('abc')*10 + count(null) + count(undefined);`,
  "proxy observes the read": `
    let calls = 0;
    const p = new Proxy({a: 1, b: 2}, {get(t,k){ calls++; return t[k]; }});
    return count(p) + 10*calls;`,
};

describe.each(BACKENDS)("truthy enumeration on %s", (backend) => {
  for (const [name, body] of Object.entries(examples)) {
    it(name, async () => {
      const source = numberProgramSource([count, body]);
      const result = await buildNumberProgram(source, backend, false, { emitWat: true });
      expect(result.value).toBe(expectedNumber(source));
      if (body === examples["values, holes and changes"])
        expect(watInstructionCount(watFunction(result.wat!, probe))).toBeGreaterThan(5);
    });
  }

  it("eliminates the count call on a local literal with a changing value", async () => {
    const source = numberProgramSource([
      count,
      `
      const flags = {red: started, green: 0, blue: true, black: 0};
      let n = 0;
      for (let i=0; i<17; i++) { flags.green = i & 1; n += count(flags); }
      return n;`,
    ]);
    const result = await buildNumberProgram(source, backend, false, { emitWat: true });
    expect(result.value).toBe(expectedNumber(source));
    const wat = result.wat!;
    const body = watFunction(wat, "body");
    const calls = watCallTargets(wat, body);
    if (backend === "wasmgc") expect(body).toContain("slot_green");
    expect(calls).not.toContain(probe);
    expect(calls.some((name) => name.startsWith("count") || name.endsWith("js.object.create-default"))).toBe(false);
  });

  it("runs the ordinary loop when every probe misses", async () => {
    const source = numberProgramSource([
      count.replace("n += 1", "n++"),
      `
      const flags = {one: 0, two: 0, three: true};
      let total = 0;
      for(let i=0;i<19;i++){ flags.one=i&1; flags.two=i&4; total+=count(flags); }
      return total;`,
    ]);
    const target = backend === "wasmgc" ? "standalone" : "linear";
    const entry = typedEntryProgram(source, [{ name: "run", arity: 0 }]);
    const result = await runProgram(entry, ["run"], { target, forcedMisses: { every: 1, first: 0 } });
    expect(result.values).toEqual([expectedNumber(source)]);
  });

  it("keeps a different receiver, side effects and a non-unit step", async () => {
    const source = numberProgramSource([
      `
      function other(o,p){ let n=0; for(const k in o) if(p[k]) n+=1; return n; }
      function twice(o){ let n=0; for(const k in o) if(o[k]) n+=2; return n; }
      function edit(o){ let n=0; for(const k in o) if(o[k]) { n+=1; delete o.b; } return n; }`,
      "const o={a:1,b:1}; return 100*other(o,{b:1})+10*twice(o)+edit(o);",
    ]);
    const result = await buildNumberProgram(source, backend, false, { emitWat: true });
    expect(result.value).toBe(expectedNumber(source));
    expect(result.wat).not.toContain("js.object.try-count-truthy");
  });
});
